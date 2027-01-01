/**
 * Pure-core Stretch Engine Systems for PIP — the Sword (docs/CONCEPT.md §Stretch list):
 *
 * 1. Sensory Escalation (#1): maps live BigNum dice counts (`1 -> 1e12+`) into deterministic
 *    audio/camera/fluid escalation tiers without DOM or audio coupling.
 * 2. Micro-Jackpots Every Turn (#2): bounded per-turn tactile bonuses (pair, two-pair,
 *    triple, straight, all-max) between Floor 5+ Jackpot Spills.
 * 3. Guard Hints Between Forges (#3): faint silver/rust foreshadowing on Pip's current guard
 *    toward the Floor 4 & Floor 7 forge thresholds without exposing the raw alignment number.
 * 4. Mutiny, Thrall & Infamy (#4): high Suspicion (>= 3) triggers a seeded Will Clash vs Host Ego;
 *    Pip wins a Thrall (0-cost overrides, alignment -2, Infamy +1) or is Thrown Down (Floor Mode,
 *    0 death notches, alignment -1, Infamy +1, wary future candidates).
 * 5. Die Surgery (#7): Paint Face (gilded face bonus), Weld Dice (fuse 2 non-Monolith dice),
 *    and Crack Die into Shards (split 1 non-Monolith die into 2-3 shard dice, min 2 faces).
 * 6. Offline Seeded Ghost Blades (#11): 100% offline deterministic rival blade generation
 *    for Zip-compatible async-feel dungeon encounters/epitaphs.
 */
import { z } from 'zod';
import { SeededRng } from '../../engine/rng.ts';
import {
  BIG_ONE,
  BIG_ZERO,
  BigNumSchema,
  addBigNum,
  compareBigNum,
  divBigNum,
  floorBigNum,
  formatBigNum,
  fromNumber,
  maxBigNum,
  toNumber,
  type BigNum,
} from './bigNum.ts';
import {
  GuardIdSchema,
  OrnateGuardIdSchema,
  type GuardId,
  type OrnateGuardId,
} from './guards.ts';
import {
  ALIGNMENT_MAX,
  ALIGNMENT_MIN,
  clampAlignment,
} from './runProgression.ts';
import { forkRunStream, createRunStreams, type RunSeed } from './runStreams.ts';

const BIG_TWO = fromNumber(2);
const BIG_FOUR = fromNumber(4);

// ============================================================================
// 1. Sensory Escalation (#1)
// ============================================================================

export const SensoryTierIdSchema = z.enum([
  'quiet_clack',
  'rising_clatter',
  'dice_cascade',
  'sand_flood',
  'seismic_avalanche',
  'singularity_tide',
]);
export type SensoryTierId = z.infer<typeof SensoryTierIdSchema>;

export const SensoryEscalationSchema = z.strictObject({
  tier: SensoryTierIdSchema,
  tierIndex: z.number().int().min(0).max(5),
  log10Dice: z.number().finite().min(0),
  intensity: z.number().finite().min(0).max(1),
  cameraShakeScale: z.number().finite().min(0).max(1),
  audioLayerGain: z.number().finite().min(0).max(1),
  pitchEscalationSemitones: z.number().finite().min(0).max(12),
  useGranularFluid: z.boolean(),
  countLabel: z.string().min(1),
});
export type SensoryEscalation = z.infer<typeof SensoryEscalationSchema>;

/**
 * Maps any live BigNum dice pool count (`0` up to `1e100+`) into deterministic
 * sensory escalation parameters for audio, camera shake, and fluid rendering.
 */
export function evaluateSensoryEscalation(diceCount: BigNum): SensoryEscalation {
  const safeCount = maxBigNum(BIG_ONE, diceCount);
  const rawLog10 = Math.max(0, safeCount.exp10 + Math.log10(Math.max(1, safeCount.mantissa)));
  const log10Dice = Number(rawLog10.toFixed(4));

  let tier: SensoryTierId;
  let tierIndex: number;
  if (rawLog10 < 1) {
    tier = 'quiet_clack';
    tierIndex = 0;
  } else if (rawLog10 < 2) {
    tier = 'rising_clatter';
    tierIndex = 1;
  } else if (rawLog10 < 3) {
    tier = 'dice_cascade';
    tierIndex = 2;
  } else if (rawLog10 < 4.7) {
    tier = 'sand_flood';
    tierIndex = 3;
  } else if (rawLog10 < 6) {
    tier = 'seismic_avalanche';
    tierIndex = 4;
  } else {
    tier = 'singularity_tide';
    tierIndex = 5;
  }

  // Smooth monotonic ramp from 1 die (0.0) to 1e9+ dice (1.0).
  const intensity = Number(Math.min(1, Math.max(0, rawLog10 / 9)).toFixed(4));
  const cameraShakeScale = Number(Math.min(1, Math.max(0, (rawLog10 - 1) / 8)).toFixed(4));
  const audioLayerGain = Number(Math.min(1, 0.25 + intensity * 0.75).toFixed(4));
  const pitchEscalationSemitones = Number(Math.min(12, rawLog10 * 1.25).toFixed(3));
  const useGranularFluid = compareBigNum(safeCount, fromNumber(2000)) > 0;

  return {
    tier,
    tierIndex,
    log10Dice,
    intensity,
    cameraShakeScale,
    audioLayerGain,
    pitchEscalationSemitones,
    useGranularFluid,
    countLabel: formatBigNum(safeCount, 0),
  };
}

// ============================================================================
// 2. Micro-Jackpots Every Turn (#2)
// ============================================================================

export const MicroJackpotKindSchema = z.enum([
  'none',
  'pair',
  'two_pair',
  'triple',
  'straight',
  'all_max',
]);
export type MicroJackpotKind = z.infer<typeof MicroJackpotKindSchema>;

export const MicroJackpotResultSchema = z.strictObject({
  kind: MicroJackpotKindSchema,
  label: z.string(),
  bonusDamage: BigNumSchema,
  bonusFaceDieIndex: z.number().int().min(0).nullable(),
  bonusWillpower: z.number().int().min(0).max(1),
});
export type MicroJackpotResult = z.infer<typeof MicroJackpotResultSchema>;

export interface MicroJackpotDieInput {
  faces: BigNum;
  rolledValue: BigNum | null;
  isOriginal?: boolean;
}

/**
 * Evaluates small bounded per-turn dice combos (only original rolled dice count,
 * capping bonuses cleanly so micro-jackpots enrich turns without exponential runaway).
 */
export function evaluateMicroJackpot(
  rolledDice: readonly MicroJackpotDieInput[],
): MicroJackpotResult {
  const originals: Array<{ index: number; faces: BigNum; valKey: string; intVal: number | null; isMax: boolean }> = [];
  for (let i = 0; i < rolledDice.length; i += 1) {
    const d = rolledDice[i];
    if (!d || d.rolledValue === null || d.isOriginal === false) continue;
    const isMax = compareBigNum(d.rolledValue, d.faces) >= 0 && compareBigNum(d.faces, BIG_TWO) >= 0;
    const intVal = d.rolledValue.exp10 <= 12 ? Math.round(toNumber(d.rolledValue)) : null;
    const valKey = `${d.rolledValue.mantissa.toPrecision(12)}e${d.rolledValue.exp10}`;
    originals.push({ index: i, faces: d.faces, valKey, intVal, isMax });
  }

  if (originals.length < 2) {
    return { kind: 'none', label: '', bonusDamage: BIG_ZERO, bonusFaceDieIndex: null, bonusWillpower: 0 };
  }

  // Highest tier: All Max (2+ original dice ALL rolling their maximum face value)
  if (originals.every((d) => d.isMax)) {
    return {
      kind: 'all_max',
      label: 'Peak Roll (+5 dmg, +1 Willpower)',
      bonusDamage: fromNumber(5),
      bonusFaceDieIndex: null,
      bonusWillpower: 1,
    };
  }

  // Check Straight: 3+ distinct consecutive integer values
  const distinctInts = Array.from(
    new Set(originals.map((d) => d.intVal).filter((v): v is number => v !== null)),
  ).sort((a, b) => a - b);
  if (distinctInts.length >= 3) {
    let streak = 1;
    for (let i = 1; i < distinctInts.length; i += 1) {
      if (distinctInts[i] === distinctInts[i - 1] + 1) {
        streak += 1;
        if (streak >= 3) {
          return {
            kind: 'straight',
            label: 'Run of Steel (+4 dmg)',
            bonusDamage: fromNumber(4),
            bonusFaceDieIndex: null,
            bonusWillpower: 0,
          };
        }
      } else {
        streak = 1;
      }
    }
  }

  // Count matching face values
  const counts = new Map<string, number[]>();
  for (const d of originals) {
    const arr = counts.get(d.valKey) ?? [];
    arr.push(d.index);
    counts.set(d.valKey, arr);
  }

  let tripleIndices: number[] | null = null;
  let pairCount = 0;
  for (const indices of counts.values()) {
    if (indices.length >= 3 && tripleIndices === null) {
      tripleIndices = indices;
    } else if (indices.length >= 2) {
      pairCount += 1;
    }
  }

  if (tripleIndices !== null) {
    return {
      kind: 'triple',
      label: 'Triple Strike (+3 dmg, +1 face)',
      bonusDamage: fromNumber(3),
      bonusFaceDieIndex: tripleIndices[0],
      bonusWillpower: 0,
    };
  }
  if (pairCount >= 2) {
    return {
      kind: 'two_pair',
      label: 'Twin Echo (+2 dmg)',
      bonusDamage: fromNumber(2),
      bonusFaceDieIndex: null,
      bonusWillpower: 0,
    };
  }
  if (pairCount === 1) {
    return {
      kind: 'pair',
      label: 'Matched Pair (+1 dmg)',
      bonusDamage: fromNumber(1),
      bonusFaceDieIndex: null,
      bonusWillpower: 0,
    };
  }

  return { kind: 'none', label: '', bonusDamage: BIG_ZERO, bonusFaceDieIndex: null, bonusWillpower: 0 };
}

// ============================================================================
// 3. Guard Hints Between Forges (#3)
// ============================================================================

export const GuardHintTintSchema = z.enum(['silver_sheen', 'neutral_iron', 'blood_rust']);
export type GuardHintTint = z.infer<typeof GuardHintTintSchema>;

export const GuardHintStrengthSchema = z.enum(['none', 'faint', 'strong']);
export type GuardHintStrength = z.infer<typeof GuardHintStrengthSchema>;

export const GuardHintSchema = z.strictObject({
  currentGuard: GuardIdSchema,
  nextForgeFloor: z.union([z.literal(4), z.literal(7)]).nullable(),
  tint: GuardHintTintSchema,
  strength: GuardHintStrengthSchema,
  projectedGuardId: OrnateGuardIdSchema,
  visualCue: z.string().min(1),
});
export type GuardHint = z.infer<typeof GuardHintSchema>;

/**
 * Computes diegetic visual foreshadowing on Pip's current guard (silver sheen vs blood rust)
 * between forge milestones without exposing the hidden numeric alignment score.
 */
export function computeGuardHint(input: {
  floor: number;
  alignment: number;
  currentGuard: GuardId;
}): GuardHint {
  const floor = Math.max(1, Math.trunc(input.floor));
  const alignment = clampAlignment(input.alignment);
  const currentGuard = GuardIdSchema.parse(input.currentGuard);

  const nextForgeFloor: 4 | 7 | null = floor < 4 ? 4 : floor < 7 ? 7 : null;
  const threshold = nextForgeFloor === 4 ? 3 : 4;

  let tint: GuardHintTint;
  let strength: GuardHintStrength;
  let projectedGuardId: OrnateGuardId;
  let visualCue: string;

  if (alignment >= threshold) {
    tint = 'silver_sheen';
    strength = 'strong';
    projectedGuardId = 'guard_chapel_cross';
    visualCue = 'Bright silver filaments trace a cross along Pip’s guard.';
  } else if (alignment > 0) {
    tint = 'silver_sheen';
    strength = 'faint';
    projectedGuardId = 'guard_nightbird_wings';
    visualCue = 'A faint pale sheen catches the iron edges of Pip’s guard.';
  } else if (alignment <= -threshold) {
    tint = 'blood_rust';
    strength = 'strong';
    projectedGuardId = 'guard_coiled_serpents';
    visualCue = 'Dark rust coils like scales across Pip’s hot crossguard.';
  } else if (alignment < 0) {
    tint = 'blood_rust';
    strength = 'faint';
    projectedGuardId = 'guard_nightbird_wings';
    visualCue = 'Thin streaks of orange rust creep down Pip’s guard.';
  } else {
    tint = 'neutral_iron';
    strength = 'none';
    projectedGuardId = 'guard_nightbird_wings';
    visualCue = 'Pip’s iron guard holds a flat, weathered sheen.';
  }

  return {
    currentGuard,
    nextForgeFloor,
    tint,
    strength,
    projectedGuardId,
    visualCue,
  };
}

// ============================================================================
// 4. Mutiny, Thrall & Infamy (#4)
// ============================================================================

export const WILL_CLASH_SUSPICION_THRESHOLD = 3;
export const MAX_INFAMY = 10;

export const WillClashOutcomeSchema = z.enum(['thrall', 'thrown_down']);
export type WillClashOutcome = z.infer<typeof WillClashOutcomeSchema>;

export const WillClashResultSchema = z.strictObject({
  outcome: WillClashOutcomeSchema,
  pipRoll: z.number().int().min(1).max(6),
  hostRoll: z.number().int().min(1).max(6),
  pipTotal: z.number().int(),
  hostTotal: z.number().int(),
  isThrall: z.boolean(),
  enterFloorMode: z.boolean(),
  deathNotchesAdded: z.literal(0),
  alignmentAfter: z.number().int().min(ALIGNMENT_MIN).max(ALIGNMENT_MAX),
  infamyAfter: z.number().int().min(0).max(MAX_INFAMY),
  nextCandidateStartingSuspicion: z.number().int().min(0).max(2),
  narrative: z.string().min(1),
});
export type WillClashResult = z.infer<typeof WillClashResultSchema>;

/**
 * Returns true when Suspicion has reached mutiny threshold (`>= 3`) on a non-Thrall host.
 */
export function shouldTriggerWillClash(suspicion: number, isThrall: boolean): boolean {
  return !isThrall && Math.trunc(suspicion) >= WILL_CLASH_SUSPICION_THRESHOLD;
}

/**
 * Starting Suspicion for newly approaching Floor Mode candidates based on Pip's Infamy.
 */
export function computeWaryStartingSuspicion(infamy: number): number {
  const clamped = Math.max(0, Math.min(MAX_INFAMY, Math.trunc(infamy)));
  if (clamped >= 3) return 2;
  if (clamped >= 1) return 1;
  return 0;
}

/**
 * Resolves a seeded Willpower Clash (`d6 + willpower` vs `d6 + hostEgo`) when Suspicion hits max:
 * - Pip wins -> Host breaks into a **Thrall** (free future overrides, alignment -2, Infamy +1).
 * - Host wins -> Pip is **Thrown Down** (enters Floor Mode, 0 death notches, alignment -1, Infamy +1).
 */
export function resolveWillClash(
  input: {
    willpower: number;
    hostEgo: number;
    alignment: number;
    infamy: number;
  },
  rng: SeededRng,
): WillClashResult {
  const willpower = Math.max(0, Math.trunc(input.willpower));
  const hostEgo = Math.max(0, Math.trunc(input.hostEgo));
  const pipRoll = rng.intRange(1, 6);
  const hostRoll = rng.intRange(1, 6);
  const pipTotal = pipRoll + willpower;
  const hostTotal = hostRoll + hostEgo;
  const pipWins = pipTotal > hostTotal || (pipTotal === hostTotal && willpower >= hostEgo);

  const infamyAfter = Math.min(MAX_INFAMY, Math.max(0, Math.trunc(input.infamy)) + 1);
  const nextCandidateStartingSuspicion = computeWaryStartingSuspicion(infamyAfter);

  if (pipWins) {
    return {
      outcome: 'thrall',
      pipRoll,
      hostRoll,
      pipTotal,
      hostTotal,
      isThrall: true,
      enterFloorMode: false,
      deathNotchesAdded: 0,
      alignmentAfter: clampAlignment(input.alignment - 2),
      infamyAfter,
      nextCandidateStartingSuspicion,
      narrative: 'The host’s eyes go hollow; their fingers lock shut around Pip’s grip.',
    };
  }

  return {
    outcome: 'thrown_down',
    pipRoll,
    hostRoll,
    pipTotal,
    hostTotal,
    isThrall: false,
    enterFloorMode: true,
    deathNotchesAdded: 0,
    alignmentAfter: clampAlignment(input.alignment - 1),
    infamyAfter,
    nextCandidateStartingSuspicion,
    narrative: 'The host hurls Pip clattering onto the barrow stone and flees into the dark.',
  };
}

// ============================================================================
// 5. Die Surgery (#7): Paint Face, Weld Dice, Crack Die into Shards
// ============================================================================

export const PaintedFaceSchema = z.strictObject({
  faceValue: BigNumSchema,
  bonusDamage: BigNumSchema,
});
export type PaintedFace = z.infer<typeof PaintedFaceSchema>;

export const SurgicalDieSchema = z.strictObject({
  id: z.number().int().min(1),
  faces: BigNumSchema,
  isMonolith: z.boolean().default(false),
  paintedFaces: z.array(PaintedFaceSchema).max(4).default([]),
});
export type SurgicalDie = z.infer<typeof SurgicalDieSchema>;

/**
 * Die Surgery — Paint Face: gilds a specific face value (`1..die.faces`) so rolling it
 * adds `bonusDamage` to attack or parry. Replaces any existing paint on the same face value.
 */
export function paintDieFace(input: {
  die: SurgicalDie;
  faceValue: BigNum;
  bonusDamage: BigNum;
}): SurgicalDie {
  const faceValue = floorBigNum(input.faceValue);
  const bonusDamage = floorBigNum(maxBigNum(BIG_ONE, input.bonusDamage));
  if (compareBigNum(faceValue, BIG_ONE) < 0 || compareBigNum(faceValue, input.die.faces) > 0) {
    throw new RangeError('Painted face value must be between 1 and die.faces.');
  }
  const existing = (input.die.paintedFaces ?? []).filter(
    (p) => compareBigNum(p.faceValue, faceValue) !== 0,
  );
  if (existing.length >= 4) {
    throw new Error('A die can hold at most 4 painted faces.');
  }
  return {
    ...input.die,
    paintedFaces: [...existing, { faceValue, bonusDamage }],
  };
}

/**
 * Computes any bonus from painted faces when `rolledValue` lands on a gilded face.
 */
export function getPaintedFaceBonus(die: SurgicalDie, rolledValue: BigNum | null): BigNum {
  if (!rolledValue || !die.paintedFaces || die.paintedFaces.length === 0) return BIG_ZERO;
  for (const p of die.paintedFaces) {
    if (compareBigNum(p.faceValue, rolledValue) === 0) {
      return p.bonusDamage;
    }
  }
  return BIG_ZERO;
}

/**
 * Die Surgery — Weld Dice: fuses two distinct non-Monolith dice into one heavier die
 * with `faces = dieA.faces + dieB.faces` (exact BigNum sum), carrying over up to 4 painted faces.
 */
export function weldDice(input: {
  dieA: SurgicalDie;
  dieB: SurgicalDie;
  nextDieId: number;
}): { weldedDie: SurgicalDie; nextDieId: number } {
  if (input.dieA.id === input.dieB.id) {
    throw new Error('Cannot weld a die with itself.');
  }
  if (input.dieA.isMonolith || input.dieB.isMonolith) {
    throw new Error('The Monolith die cannot be welded.');
  }
  const combinedFaces = floorBigNum(addBigNum(input.dieA.faces, input.dieB.faces));
  const mergedPaints: PaintedFace[] = [];
  for (const p of [...(input.dieA.paintedFaces ?? []), ...(input.dieB.paintedFaces ?? [])]) {
    if (mergedPaints.length >= 4) break;
    if (!mergedPaints.some((m) => compareBigNum(m.faceValue, p.faceValue) === 0)) {
      mergedPaints.push(p);
    }
  }
  return {
    weldedDie: {
      id: input.nextDieId,
      faces: combinedFaces,
      isMonolith: false,
      paintedFaces: mergedPaints,
    },
    nextDieId: input.nextDieId + 1,
  };
}

/**
 * Die Surgery — Crack Die into Shards: splits 1 non-Monolith die (`faces >= 4`) into
 * `shardCount` (`2` or `3`) shard dice, each with `max(2, floor(faces / shardCount) + 1)` faces.
 */
export function crackDieIntoShards(input: {
  die: SurgicalDie;
  shardCount: 2 | 3;
  nextDieId: number;
}): { shards: SurgicalDie[]; nextDieId: number } {
  if (input.die.isMonolith) {
    throw new Error('The Monolith die cannot be cracked.');
  }
  if (compareBigNum(input.die.faces, BIG_FOUR) < 0) {
    throw new Error('A die must have at least 4 faces to crack into shards.');
  }
  const count = input.shardCount === 3 ? 3 : 2;
  const perShard = maxBigNum(
    BIG_TWO,
    addBigNum(floorBigNum(divBigNum(input.die.faces, fromNumber(count))), BIG_ONE),
  );
  const shards: SurgicalDie[] = [];
  let idCursor = input.nextDieId;
  for (let i = 0; i < count; i += 1) {
    shards.push({
      id: idCursor,
      faces: perShard,
      isMonolith: false,
      paintedFaces: [],
    });
    idCursor += 1;
  }
  return { shards, nextDieId: idCursor };
}

// ============================================================================
// 6. Offline Seeded Ghost Blades (#11)
// ============================================================================

export const GhostBladeSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  epitaph: z.string().min(1),
  floor: z.number().int().min(1).max(9),
  alignmentBand: z.enum(['vow', 'mixed', 'devour']),
  guardId: OrnateGuardIdSchema,
  signatureRuneId: z.string().min(1),
  diceCount: BigNumSchema,
  maxDieFaces: BigNumSchema,
  hostFallCount: z.number().int().min(0),
});
export type GhostBlade = z.infer<typeof GhostBladeSchema>;

const GHOST_BLADE_NAMES = [
  'Ash-Vow',
  'Cinder-Fang',
  'Marrow-Pin',
  'Bell-Riven',
  'Gallow-Spire',
  'Salt-Edge',
  'Vesper-Bite',
  'Iron-Cant',
] as const;

const GHOST_BLADE_RUNES = [
  'rune_warrior_whetstone',
  'rune_thief_twin',
  'rune_sorceress_echo',
  'rune_pommel_median',
  'rune_crossguard_temper',
  'rune_tip_crucible',
] as const;

const FLOOR_DICE_CURVE = [5, 6, 7, 184, 2400, 48000, 1_000_000, 1_000_000_000, 1_000_000_000_000] as const;
const FLOOR_FACES_CURVE = [7, 10, 14, 20, 40, 80, 1000, 100_000, 100_000_000] as const;

/**
 * Deterministically generates an offline seeded Ghost Blade (rival sword relic/epitaph)
 * calibrated to `floor`, working 100% offline with zero network calls.
 */
export function generateSeededGhostBlade(
  seed: RunSeed,
  floor: number,
  index = 0,
): GhostBlade {
  const clampedFloor = Math.max(1, Math.min(9, Math.trunc(floor)));
  const streams = createRunStreams(seed);
  const rng = forkRunStream(streams, 'rooms', `ghost_blade_${clampedFloor}_${Math.trunc(index)}`);

  const name = GHOST_BLADE_NAMES[rng.intRange(0, GHOST_BLADE_NAMES.length - 1)];
  const bandRoll = rng.intRange(0, 2);
  const alignmentBand: 'vow' | 'mixed' | 'devour' =
    bandRoll === 0 ? 'vow' : bandRoll === 1 ? 'mixed' : 'devour';
  const guardId: OrnateGuardId =
    alignmentBand === 'vow'
      ? 'guard_chapel_cross'
      : alignmentBand === 'devour'
        ? 'guard_coiled_serpents'
        : 'guard_nightbird_wings';
  const signatureRuneId = GHOST_BLADE_RUNES[rng.intRange(0, GHOST_BLADE_RUNES.length - 1)];
  const hostFallCount = alignmentBand === 'vow' ? rng.intRange(0, 2) : alignmentBand === 'devour' ? rng.intRange(3, 8) : rng.intRange(1, 5);
  const baseDice = FLOOR_DICE_CURVE[clampedFloor - 1];
  const baseFaces = FLOOR_FACES_CURVE[clampedFloor - 1];
  const variance = 0.8 + rng.nextFloat() * 0.4;
  const diceCount = fromNumber(Math.max(3, Math.round(baseDice * variance)));
  const maxDieFaces = fromNumber(Math.max(6, Math.round(baseFaces * variance)));

  const epitaph =
    alignmentBand === 'vow'
      ? `${name} shattered on floor ${clampedFloor} shielding its carrier from the killing blow.`
      : alignmentBand === 'devour'
        ? `${name} burned through ${hostFallCount} hosts before floor ${clampedFloor} broke its steel.`
        : `${name} lies wedged in floor ${clampedFloor} stone, ${formatBigNum(diceCount, 0)} cold memories scattered around its hilt.`;

  return GhostBladeSchema.parse({
    id: `ghost_blade_${clampedFloor}_${Math.trunc(index)}_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
    name,
    epitaph,
    floor: clampedFloor,
    alignmentBand,
    guardId,
    signatureRuneId,
    diceCount,
    maxDieFaces,
    hostFallCount,
  });
}
