/**
 * Slay the Spire × Darkest Dungeon Hybrid 2D Pose-Swap & VFX Renderer.
 *
 * Instead of bending rigid non-deforming paper-doll quads 120°+ with IK,
 * each stance and high-drama combat beat swaps to a unified painted key pose
 * driven by snappy Slay-the-Spire root lunges, hitstop holds, squash-and-stretch,
 * white/crimson hit flashes, and live painted slash/arcane VFX arcs.
 */
import type { EquipmentMode } from './equipment.ts';

export type HybridCharacterId = 'sorceress' | 'warrior';

export type HybridClipId = 'idle' | 'walk' | 'attack' | 'hurt' | 'die' | 'pickup';

export type SorceressPoseId =
  | 'idle_one_hand'
  | 'idle_two_hand'
  | 'idle_empty'
  | 'attack_one_hand'
  | 'attack_two_hand'
  | 'attack_empty'
  | 'hurt'
  | 'die'
  | 'pickup';

export interface HybridPoseMeta {
  readonly id: SorceressPoseId;
  readonly relPath: string;
  readonly w: number;
  readonly h: number;
  readonly anchorX: number;
  readonly anchorY: number;
}

export const SORCERESS_HYBRID_POSES: Readonly<Record<SorceressPoseId, HybridPoseMeta>> = {
  idle_one_hand: {
    id: 'idle_one_hand',
    relPath: 'assets/art/sorceress/poses/idle_one_hand.png',
    w: 448,
    h: 480,
    anchorX: 0.4531,
    anchorY: 0.985,
  },
  idle_two_hand: {
    id: 'idle_two_hand',
    relPath: 'assets/art/sorceress/poses/idle_two_hand.png',
    w: 364,
    h: 480,
    anchorX: 0.5577,
    anchorY: 0.985,
  },
  idle_empty: {
    id: 'idle_empty',
    relPath: 'assets/art/sorceress/poses/idle_empty.png',
    w: 343,
    h: 480,
    anchorX: 0.5918,
    anchorY: 0.985,
  },
  attack_one_hand: {
    id: 'attack_one_hand',
    relPath: 'assets/art/sorceress/poses/attack_one_hand.png',
    w: 505,
    h: 480,
    anchorX: 0.2693,
    anchorY: 0.985,
  },
  attack_two_hand: {
    id: 'attack_two_hand',
    relPath: 'assets/art/sorceress/poses/attack_two_hand.png',
    w: 516,
    h: 480,
    anchorX: 0.3934,
    anchorY: 0.985,
  },
  attack_empty: {
    id: 'attack_empty',
    relPath: 'assets/art/sorceress/poses/attack_empty.png',
    w: 339,
    h: 480,
    anchorX: 0.5988,
    anchorY: 0.985,
  },
  hurt: {
    id: 'hurt',
    relPath: 'assets/art/sorceress/poses/hurt.png',
    w: 450,
    h: 480,
    anchorX: 0.4267,
    anchorY: 0.985,
  },
  die: {
    id: 'die',
    relPath: 'assets/art/sorceress/poses/die.png',
    w: 660,
    h: 244,
    anchorX: 0.603,
    anchorY: 0.985,
  },
  pickup: {
    id: 'pickup',
    relPath: 'assets/art/sorceress/poses/pickup.png',
    w: 456,
    h: 420,
    anchorX: 0.6908,
    anchorY: 0.985,
  },
};

export type SorceressIdlePoseId = 'idle_one_hand' | 'idle_two_hand' | 'idle_empty';

export type SorceressIdleLayerId =
  | 'hair_back'
  | 'skirt_cloak'
  | 'legs'
  | 'leg_back'
  | 'leg_front'
  | 'thigh_back'
  | 'shin_back'
  | 'thigh_front'
  | 'shin_front'
  | 'torso_head'
  | 'arm_offhand'
  | 'arm_lead';

export interface IdleLayerMeta {
  readonly id: SorceressIdleLayerId;
  readonly relPath: string;
  readonly z: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly pivotX: number;
  readonly pivotY: number;
  readonly parent?: 'thigh_back' | 'thigh_front';
}

export interface IdleLayerTransform {
  readonly dx: number;
  readonly dy: number;
  readonly rotationRad: number;
}

/**
 * Darkest-Dungeon multi-layer idle puppets sliced directly from the unified idle paintings.
 * Soft inward overlaps tucked behind shoulders/belt keep joints 100% seamless while hair,
 * cloak/skirt, legs, torso/head, and arms animate on independent staggered rhythms.
 */
export const SORCERESS_IDLE_LAYERS: Readonly<Record<SorceressIdlePoseId, readonly IdleLayerMeta[]>> = {
  idle_one_hand: [
    { id: 'hair_back', relPath: 'assets/art/sorceress/idle_layers/idle_one_hand_hair_back.png', z: 0, x: 48, y: 10, w: 151, h: 156, pivotX: 176, pivotY: 72 },
    { id: 'skirt_cloak', relPath: 'assets/art/sorceress/idle_layers/idle_one_hand_skirt_cloak.png', z: 1, x: 1, y: 182, w: 181, h: 248, pivotX: 162, pivotY: 202 },
    { id: 'arm_offhand', relPath: 'assets/art/sorceress/idle_layers/idle_one_hand_arm_offhand.png', z: 2, x: 66, y: 47, w: 115, h: 130, pivotX: 158, pivotY: 112 },
    { id: 'arm_lead', relPath: 'assets/art/sorceress/idle_layers/idle_one_hand_arm_lead.png', z: 3, x: 216, y: 56, w: 232, h: 182, pivotX: 236, pivotY: 112 },
    { id: 'thigh_back', relPath: 'assets/art/sorceress/idle_layers/idle_one_hand_thigh_back.png', z: 4, x: 188, y: 206, w: 61, h: 157, pivotX: 218, pivotY: 240 },
    { id: 'shin_back', relPath: 'assets/art/sorceress/idle_layers/idle_one_hand_shin_back.png', z: 5, x: 188, y: 316, w: 67, h: 161, pivotX: 212, pivotY: 334, parent: 'thigh_back' },
    { id: 'thigh_front', relPath: 'assets/art/sorceress/idle_layers/idle_one_hand_thigh_front.png', z: 6, x: 146, y: 206, w: 67, h: 157, pivotX: 182, pivotY: 240 },
    { id: 'shin_front', relPath: 'assets/art/sorceress/idle_layers/idle_one_hand_shin_front.png', z: 7, x: 152, y: 316, w: 65, h: 164, pivotX: 184, pivotY: 334, parent: 'thigh_front' },
    { id: 'torso_head', relPath: 'assets/art/sorceress/idle_layers/idle_one_hand_torso_head.png', z: 8, x: 144, y: 0, w: 104, h: 322, pivotX: 202, pivotY: 202 },
  ],
  idle_two_hand: [
    { id: 'hair_back', relPath: 'assets/art/sorceress/idle_layers/idle_two_hand_hair_back.png', z: 0, x: 52, y: 10, w: 147, h: 173, pivotX: 176, pivotY: 72 },
    { id: 'skirt_cloak', relPath: 'assets/art/sorceress/idle_layers/idle_two_hand_skirt_cloak.png', z: 1, x: 0, y: 181, w: 182, h: 249, pivotX: 162, pivotY: 202 },
    { id: 'thigh_back', relPath: 'assets/art/sorceress/idle_layers/idle_two_hand_thigh_back.png', z: 2, x: 188, y: 206, w: 61, h: 157, pivotX: 218, pivotY: 240 },
    { id: 'shin_back', relPath: 'assets/art/sorceress/idle_layers/idle_two_hand_shin_back.png', z: 3, x: 188, y: 316, w: 67, h: 161, pivotX: 212, pivotY: 334, parent: 'thigh_back' },
    { id: 'thigh_front', relPath: 'assets/art/sorceress/idle_layers/idle_two_hand_thigh_front.png', z: 4, x: 146, y: 206, w: 67, h: 157, pivotX: 182, pivotY: 240 },
    { id: 'shin_front', relPath: 'assets/art/sorceress/idle_layers/idle_two_hand_shin_front.png', z: 5, x: 152, y: 316, w: 65, h: 164, pivotX: 184, pivotY: 334, parent: 'thigh_front' },
    { id: 'torso_head', relPath: 'assets/art/sorceress/idle_layers/idle_two_hand_torso_head.png', z: 6, x: 140, y: 0, w: 112, h: 322, pivotX: 202, pivotY: 202 },
    { id: 'arm_lead', relPath: 'assets/art/sorceress/idle_layers/idle_two_hand_arm_lead.png', z: 7, x: 122, y: 25, w: 242, h: 180, pivotX: 185, pivotY: 130 },
  ],
  idle_empty: [
    { id: 'hair_back', relPath: 'assets/art/sorceress/idle_layers/idle_empty_hair_back.png', z: 0, x: 48, y: 10, w: 151, h: 156, pivotX: 176, pivotY: 72 },
    { id: 'skirt_cloak', relPath: 'assets/art/sorceress/idle_layers/idle_empty_skirt_cloak.png', z: 1, x: 0, y: 181, w: 182, h: 249, pivotX: 162, pivotY: 202 },
    { id: 'arm_offhand', relPath: 'assets/art/sorceress/idle_layers/idle_empty_arm_offhand.png', z: 2, x: 66, y: 48, w: 115, h: 130, pivotX: 158, pivotY: 112 },
    { id: 'arm_lead', relPath: 'assets/art/sorceress/idle_layers/idle_empty_arm_lead.png', z: 3, x: 216, y: 88, w: 127, h: 115, pivotX: 236, pivotY: 112 },
    { id: 'thigh_back', relPath: 'assets/art/sorceress/idle_layers/idle_empty_thigh_back.png', z: 4, x: 188, y: 206, w: 61, h: 157, pivotX: 218, pivotY: 240 },
    { id: 'shin_back', relPath: 'assets/art/sorceress/idle_layers/idle_empty_shin_back.png', z: 5, x: 188, y: 316, w: 67, h: 161, pivotX: 212, pivotY: 334, parent: 'thigh_back' },
    { id: 'thigh_front', relPath: 'assets/art/sorceress/idle_layers/idle_empty_thigh_front.png', z: 6, x: 146, y: 206, w: 67, h: 157, pivotX: 182, pivotY: 240 },
    { id: 'shin_front', relPath: 'assets/art/sorceress/idle_layers/idle_empty_shin_front.png', z: 7, x: 152, y: 316, w: 65, h: 164, pivotX: 184, pivotY: 334, parent: 'thigh_front' },
    { id: 'torso_head', relPath: 'assets/art/sorceress/idle_layers/idle_empty_torso_head.png', z: 8, x: 143, y: 0, w: 106, h: 322, pivotX: 202, pivotY: 202 },
  ],
};

export const WARRIOR_HYBRID_POSES: Readonly<Record<SorceressPoseId, HybridPoseMeta>> = {
  idle_one_hand: {
    id: 'idle_one_hand',
    relPath: 'assets/art/warrior/poses/idle_one_hand.png',
    w: 665,
    h: 480,
    anchorX: 0.465,
    anchorY: 0.985,
  },
  idle_two_hand: {
    id: 'idle_two_hand',
    relPath: 'assets/art/warrior/poses/idle_two_hand.png',
    w: 624,
    h: 480,
    anchorX: 0.5161,
    anchorY: 0.985,
  },
  idle_empty: {
    id: 'idle_empty',
    relPath: 'assets/art/warrior/poses/idle_empty.png',
    w: 543,
    h: 480,
    anchorX: 0.5938,
    anchorY: 0.985,
  },
  attack_one_hand: {
    id: 'attack_one_hand',
    relPath: 'assets/art/warrior/poses/attack_one_hand.png',
    w: 669,
    h: 480,
    anchorX: 0.4417,
    anchorY: 0.985,
  },
  attack_two_hand: {
    id: 'attack_two_hand',
    relPath: 'assets/art/warrior/poses/attack_two_hand.png',
    w: 680,
    h: 415,
    anchorX: 0.3711,
    anchorY: 0.985,
  },
  attack_empty: {
    id: 'attack_empty',
    relPath: 'assets/art/warrior/poses/attack_empty.png',
    w: 557,
    h: 480,
    anchorX: 0.5792,
    anchorY: 0.985,
  },
  hurt: {
    id: 'hurt',
    relPath: 'assets/art/warrior/poses/hurt.png',
    w: 665,
    h: 480,
    anchorX: 0.4647,
    anchorY: 0.985,
  },
  die: {
    id: 'die',
    relPath: 'assets/art/warrior/poses/die.png',
    w: 545,
    h: 250,
    anchorX: 0.7461,
    anchorY: 0.985,
  },
  pickup: {
    id: 'pickup',
    relPath: 'assets/art/warrior/poses/pickup.png',
    w: 596,
    h: 420,
    anchorX: 0.6962,
    anchorY: 0.985,
  },
};

export const WARRIOR_IDLE_LAYERS: Readonly<Record<SorceressIdlePoseId, readonly IdleLayerMeta[]>> = {
  idle_one_hand: [
    { id: 'hair_back', relPath: 'assets/art/warrior/idle_layers/idle_one_hand_hair_back.png', z: 0, x: 216, y: 22, w: 89, h: 90, pivotX: 286, pivotY: 56 },
    { id: 'skirt_cloak', relPath: 'assets/art/warrior/idle_layers/idle_one_hand_skirt_cloak.png', z: 1, x: 0, y: 89, w: 269, h: 287, pivotX: 246, pivotY: 118 },
    { id: 'arm_offhand', relPath: 'assets/art/warrior/idle_layers/idle_one_hand_arm_offhand.png', z: 2, x: 134, y: 98, w: 127, h: 117, pivotX: 238, pivotY: 134 },
    { id: 'arm_lead', relPath: 'assets/art/warrior/idle_layers/idle_one_hand_arm_lead.png', z: 3, x: 350, y: 0, w: 315, h: 199, pivotX: 376, pivotY: 128 },
    { id: 'thigh_back', relPath: 'assets/art/warrior/idle_layers/idle_one_hand_thigh_back.png', z: 4, x: 163, y: 231, w: 147, h: 145, pivotX: 260, pivotY: 268 },
    { id: 'shin_back', relPath: 'assets/art/warrior/idle_layers/idle_one_hand_shin_back.png', z: 5, x: 157, y: 321, w: 135, h: 159, pivotX: 236, pivotY: 338, parent: 'thigh_back' },
    { id: 'thigh_front', relPath: 'assets/art/warrior/idle_layers/idle_one_hand_thigh_front.png', z: 6, x: 299, y: 231, w: 115, h: 145, pivotX: 348, pivotY: 268 },
    { id: 'shin_front', relPath: 'assets/art/warrior/idle_layers/idle_one_hand_shin_front.png', z: 7, x: 311, y: 321, w: 132, h: 151, pivotX: 368, pivotY: 338, parent: 'thigh_front' },
    { id: 'torso_head', relPath: 'assets/art/warrior/idle_layers/idle_one_hand_torso_head.png', z: 8, x: 223, y: 20, w: 183, h: 341, pivotX: 306, pivotY: 224 },
  ],
  idle_two_hand: [
    { id: 'hair_back', relPath: 'assets/art/warrior/idle_layers/idle_two_hand_hair_back.png', z: 0, x: 219, y: 4, w: 86, h: 100, pivotX: 292, pivotY: 48 },
    { id: 'skirt_cloak', relPath: 'assets/art/warrior/idle_layers/idle_two_hand_skirt_cloak.png', z: 1, x: 0, y: 88, w: 269, h: 288, pivotX: 248, pivotY: 112 },
    { id: 'thigh_back', relPath: 'assets/art/warrior/idle_layers/idle_two_hand_thigh_back.png', z: 2, x: 163, y: 231, w: 161, h: 145, pivotX: 272, pivotY: 268 },
    { id: 'shin_back', relPath: 'assets/art/warrior/idle_layers/idle_two_hand_shin_back.png', z: 3, x: 165, y: 321, w: 141, h: 158, pivotX: 246, pivotY: 338, parent: 'thigh_back' },
    { id: 'thigh_front', relPath: 'assets/art/warrior/idle_layers/idle_two_hand_thigh_front.png', z: 4, x: 311, y: 231, w: 121, h: 145, pivotX: 362, pivotY: 268 },
    { id: 'shin_front', relPath: 'assets/art/warrior/idle_layers/idle_two_hand_shin_front.png', z: 5, x: 323, y: 321, w: 138, h: 151, pivotX: 384, pivotY: 338, parent: 'thigh_front' },
    { id: 'torso_head', relPath: 'assets/art/warrior/idle_layers/idle_two_hand_torso_head.png', z: 6, x: 237, y: 0, w: 174, h: 356, pivotX: 320, pivotY: 224 },
    { id: 'arm_lead', relPath: 'assets/art/warrior/idle_layers/idle_two_hand_arm_lead.png', z: 7, x: 217, y: 9, w: 407, h: 237, pivotX: 305, pivotY: 168 },
  ],
  idle_empty: [
    { id: 'hair_back', relPath: 'assets/art/warrior/idle_layers/idle_empty_hair_back.png', z: 0, x: 219, y: 5, w: 86, h: 99, pivotX: 292, pivotY: 48 },
    { id: 'skirt_cloak', relPath: 'assets/art/warrior/idle_layers/idle_empty_skirt_cloak.png', z: 1, x: 0, y: 89, w: 269, h: 286, pivotX: 248, pivotY: 112 },
    { id: 'arm_offhand', relPath: 'assets/art/warrior/idle_layers/idle_empty_arm_offhand.png', z: 2, x: 134, y: 86, w: 129, h: 123, pivotX: 240, pivotY: 128 },
    { id: 'arm_lead', relPath: 'assets/art/warrior/idle_layers/idle_empty_arm_lead.png', z: 3, x: 352, y: 84, w: 191, h: 107, pivotX: 380, pivotY: 122 },
    { id: 'thigh_back', relPath: 'assets/art/warrior/idle_layers/idle_empty_thigh_back.png', z: 4, x: 163, y: 231, w: 153, h: 145, pivotX: 266, pivotY: 268 },
    { id: 'shin_back', relPath: 'assets/art/warrior/idle_layers/idle_empty_shin_back.png', z: 5, x: 166, y: 321, w: 132, h: 159, pivotX: 242, pivotY: 338, parent: 'thigh_back' },
    { id: 'thigh_front', relPath: 'assets/art/warrior/idle_layers/idle_empty_thigh_front.png', z: 6, x: 305, y: 231, w: 128, h: 145, pivotX: 356, pivotY: 268 },
    { id: 'shin_front', relPath: 'assets/art/warrior/idle_layers/idle_empty_shin_front.png', z: 7, x: 317, y: 321, w: 145, h: 151, pivotX: 378, pivotY: 338, parent: 'thigh_front' },
    { id: 'torso_head', relPath: 'assets/art/warrior/idle_layers/idle_empty_torso_head.png', z: 8, x: 231, y: 0, w: 183, h: 356, pivotX: 314, pivotY: 224 },
  ],
};

interface HybridCharacterCatalogEntry {
  readonly poses: Readonly<Record<SorceressPoseId, HybridPoseMeta>>;
  readonly idleLayers: Readonly<Record<SorceressIdlePoseId, readonly IdleLayerMeta[]>>;
  readonly hasArcaneHandAura: boolean;
}

const HYBRID_CHARACTER_CATALOG: Readonly<Record<HybridCharacterId, HybridCharacterCatalogEntry>> = {
  sorceress: {
    poses: SORCERESS_HYBRID_POSES,
    idleLayers: SORCERESS_IDLE_LAYERS,
    hasArcaneHandAura: true,
  },
  warrior: {
    poses: WARRIOR_HYBRID_POSES,
    idleLayers: WARRIOR_IDLE_LAYERS,
    hasArcaneHandAura: false,
  },
};

const DEG2RAD = Math.PI / 180;

/**
 * Evaluates independent staggered Darkest-Dungeon idle transforms (in sprite-local 480px space)
 * so hair, crimson skirt/cloak, grounded legs, torso/head, and each arm breathe on separate phases.
 */
function legWalkAngles(p: number, strideDeg: number, kneeDeg: number): { thighRad: number; kneeRelRad: number } {
  const s = Math.sin(p);
  const c = Math.cos(p);
  // Facing right on Y-down canvas: negative rotation swings thigh forward-right,
  // positive rotation bends knee backward (lifting the boot naturally off the flagstones).
  const thighRad = -s * strideDeg * DEG2RAD;
  const swingBend = Math.max(0, c) * kneeDeg;
  const toeOffBend = Math.max(0, -s - 0.25) * (kneeDeg * 0.45);
  return { thighRad, kneeRelRad: (swingBend + toeOffBend) * DEG2RAD };
}

export function evaluateIdleLayerTransforms(
  phaseRad: number,
  reducedMotion = false,
  isWalk = false,
  character: HybridCharacterId = 'sorceress',
): Readonly<Record<SorceressIdleLayerId, IdleLayerTransform>> {
  const zero: IdleLayerTransform = { dx: 0, dy: 0, rotationRad: 0 };
  if (reducedMotion) {
    return {
      hair_back: zero,
      skirt_cloak: zero,
      legs: zero,
      leg_back: zero,
      leg_front: zero,
      thigh_back: zero,
      shin_back: zero,
      thigh_front: zero,
      shin_front: zero,
      torso_head: zero,
      arm_offhand: zero,
      arm_lead: zero,
    };
  }
  if (isWalk) {
    const stride = Math.sin(phaseRad);
    const bob = Math.abs(Math.cos(phaseRad)) * 6.0;
    const isWarrior = character === 'warrior';
    const hipPull = isWarrior ? 28.0 : 8.0;
    const strideDeg = isWarrior ? 24.0 : 21.0;
    const kneeDeg = isWarrior ? 38.0 : 36.0;
    const frontLeg = legWalkAngles(phaseRad, strideDeg, kneeDeg);
    const backLeg = legWalkAngles(phaseRad + Math.PI, strideDeg, kneeDeg);
    return {
      hair_back: {
        dx: 0,
        dy: -bob,
        rotationRad: (-4.0 + Math.sin(phaseRad - 0.6) * 5.0) * DEG2RAD,
      },
      skirt_cloak: {
        dx: 0,
        dy: -bob * 0.6,
        rotationRad: (-6.0 + Math.sin(phaseRad - 0.9) * 6.0) * DEG2RAD,
      },
      legs: zero,
      leg_back: zero,
      leg_front: zero,
      thigh_back: {
        dx: isWarrior ? hipPull : -hipPull,
        dy: -bob * 0.6,
        rotationRad: backLeg.thighRad,
      },
      shin_back: {
        dx: 0,
        dy: 0,
        rotationRad: backLeg.kneeRelRad,
      },
      thigh_front: {
        dx: isWarrior ? -hipPull : hipPull,
        dy: -bob * 0.6,
        rotationRad: frontLeg.thighRad,
      },
      shin_front: {
        dx: 0,
        dy: 0,
        rotationRad: frontLeg.kneeRelRad,
      },
      torso_head: {
        dx: 0,
        dy: -bob,
        rotationRad: (3.0 + Math.sin(phaseRad * 2.0) * 1.4) * DEG2RAD,
      },
      arm_offhand: {
        dx: 0,
        dy: -bob,
        rotationRad: stride * 10.0 * DEG2RAD,
      },
      arm_lead: {
        dx: 0,
        dy: -bob,
        rotationRad: -stride * 8.0 * DEG2RAD,
      },
    };
  }
  const breath = Math.sin(phaseRad);
  return {
    hair_back: {
      dx: 0,
      dy: -breath * 2.6,
      rotationRad: Math.sin(phaseRad - 0.85) * 4.8 * DEG2RAD,
    },
    skirt_cloak: {
      dx: 0,
      dy: -breath * 0.8,
      rotationRad: Math.sin(phaseRad - 1.25) * 5.4 * DEG2RAD,
    },
    legs: {
      dx: 0,
      dy: 0,
      rotationRad: Math.sin(phaseRad) * 0.9 * DEG2RAD,
    },
    leg_back: zero,
    leg_front: zero,
    thigh_back: zero,
    shin_back: zero,
    thigh_front: zero,
    shin_front: zero,
    torso_head: {
      dx: 0,
      dy: -breath * 3.4,
      rotationRad: Math.sin(phaseRad - 0.15) * 1.6 * DEG2RAD,
    },
    arm_offhand: {
      dx: 0,
      dy: -breath * 3.4 - Math.sin(phaseRad - 0.65) * 2.8,
      rotationRad: Math.sin(phaseRad - 0.65) * 4.4 * DEG2RAD,
    },
    arm_lead: {
      dx: 0,
      dy: -breath * 3.4 - Math.sin(phaseRad - 0.35) * 1.9,
      rotationRad: Math.sin(phaseRad - 0.35) * 3.4 * DEG2RAD,
    },
  };
}

export const HYBRID_CLIP_DURATIONS: Readonly<Record<HybridClipId, number>> = {
  idle: 2.8,
  walk: 0.8,
  attack: 0.48,
  hurt: 0.34,
  die: 0.9,
  pickup: 0.76,
};

export interface HybridPoseSample {
  poseId: SorceressPoseId;
  offsetX: number; // fraction of standing sprite height
  offsetY: number; // fraction of standing sprite height (positive = up)
  scaleX: number;
  scaleY: number;
  rotationRad: number;
  flashAlpha: number;
  flashColor: string;
  vfxKind: 'none' | 'slash_1h' | 'slash_2h' | 'arcane_blast' | 'pickup_glint';
  vfxProgress: number; // 0..1
  ambientPulse: number; // 0..1 subtle violet flame pulse
  useLayeredIdle: boolean;
  isWalk: boolean;
  idlePhaseRad: number;
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function smoothstep(t: number): number {
  const u = clamp01(t);
  return u * u * (3 - 2 * u);
}

function easeOutCubic(t: number): number {
  const u = clamp01(t);
  return 1 - (1 - u) * (1 - u) * (1 - u);
}

function idlePoseFor(mode: EquipmentMode): SorceressPoseId {
  if (mode === 'two-hand') return 'idle_two_hand';
  if (mode === 'empty') return 'idle_empty';
  return 'idle_one_hand';
}

function attackPoseFor(mode: EquipmentMode): SorceressPoseId {
  if (mode === 'two-hand') return 'attack_two_hand';
  if (mode === 'empty') return 'attack_empty';
  return 'attack_one_hand';
}

/**
 * Pure, deterministic evaluator for Slay-the-Spire × Darkest-Dungeon hybrid motion.
 * Computes exact pose selection, root lunge/recoil, squash-and-stretch, hit flash, and VFX state.
 */
export function evaluateHybridPose(
  clip: HybridClipId,
  time: number,
  mode: EquipmentMode,
  reducedMotion = false,
): HybridPoseSample {
  const dur = HYBRID_CLIP_DURATIONS[clip];
  const t = clip === 'idle' || clip === 'walk'
    ? ((time % dur) + dur) % dur
    : Math.max(0, Math.min(dur, time));
  const idleId = idlePoseFor(mode);

  const base: HybridPoseSample = {
    poseId: idleId,
    offsetX: 0,
    offsetY: 0,
    scaleX: 1,
    scaleY: 1,
    rotationRad: 0,
    flashAlpha: 0,
    flashColor: '#ffffff',
    vfxKind: 'none',
    vfxProgress: 0,
    ambientPulse: reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin((t / dur) * Math.PI * 2),
    useLayeredIdle: false,
    isWalk: false,
    idlePhaseRad: 0,
  };

  if (clip === 'idle') {
    if (reducedMotion) return base;
    const phase = (t / dur) * Math.PI * 2;
    // Multi-layer Darkest-Dungeon idle: hair, cloak, legs, torso, and arms move independently
    // rather than squishing the entire sprite as one flat image.
    base.useLayeredIdle = true;
    base.isWalk = false;
    base.idlePhaseRad = phase;
    return base;
  }

  if (clip === 'walk') {
    if (reducedMotion) return base;
    const phase = (t / dur) * Math.PI * 2;
    base.useLayeredIdle = true;
    base.isWalk = true;
    base.idlePhaseRad = phase;
    return base;
  }

  if (clip === 'attack') {
    const vfxKind = mode === 'empty' ? 'arcane_blast' : mode === 'two-hand' ? 'slash_2h' : 'slash_1h';
    if (reducedMotion) {
      base.poseId = attackPoseFor(mode);
      base.offsetX = 0.14;
      base.vfxKind = vfxKind;
      base.vfxProgress = 0.5;
      return base;
    }
    if (t < 0.11) {
      // Anticipation coil back
      const u = smoothstep(t / 0.11);
      base.poseId = idleId;
      base.offsetX = -0.065 * u;
      base.scaleX = 1 - 0.035 * u;
      base.scaleY = 1 + 0.025 * u;
      base.rotationRad = -0.045 * u;
    } else if (t < 0.29) {
      // Explosive Slay-the-Spire lunge + Key-Pose swap + 60ms hitstop hold + live Slash/Arcane VFX
      const u = easeOutCubic((t - 0.11) / 0.08);
      const settle = t > 0.22 ? smoothstep((t - 0.22) / 0.07) : 0;
      base.poseId = attackPoseFor(mode);
      base.offsetX = -0.04 + 0.26 * u - 0.03 * settle;
      base.offsetY = 0.014 * Math.sin(u * Math.PI);
      base.scaleX = 1 + 0.055 * (1 - settle * 0.6);
      base.scaleY = 1 - 0.025 * (1 - settle * 0.6);
      base.rotationRad = 0.025 * u;
      base.vfxKind = vfxKind;
      base.vfxProgress = clamp01((t - 0.115) / 0.175);
    } else {
      // Springy return to heroic idle
      const u = smoothstep((t - 0.29) / (dur - 0.29));
      base.poseId = t < 0.35 ? attackPoseFor(mode) : idleId;
      base.offsetX = 0.19 * (1 - u);
      base.scaleX = 1 + 0.02 * (1 - u);
      base.scaleY = 1 - 0.01 * (1 - u);
      if (t < 0.36) {
        base.vfxKind = vfxKind;
        base.vfxProgress = clamp01(0.85 + ((t - 0.29) / 0.07) * 0.15);
      }
    }
    return base;
  }

  if (clip === 'hurt') {
    if (reducedMotion) {
      base.poseId = 'hurt';
      base.offsetX = -0.08;
      base.flashAlpha = 0.25;
      base.flashColor = '#ff5a52';
      return base;
    }
    if (t < 0.17) {
      const u = easeOutCubic(t / 0.055);
      base.poseId = 'hurt';
      base.offsetX = -0.12 * u;
      base.offsetY = 0.012 * Math.sin(u * Math.PI);
      base.rotationRad = -0.065 * u;
      base.scaleX = 1 - 0.03 * u;
      base.scaleY = 1 + 0.02 * u;
      base.flashAlpha = t < 0.08 ? 0.55 * (1 - t / 0.08) : 0.22 * (1 - (t - 0.08) / 0.09);
      base.flashColor = t < 0.06 ? '#fff2e8' : '#ff4038';
    } else {
      const u = smoothstep((t - 0.17) / (dur - 0.17));
      base.poseId = t < 0.24 ? 'hurt' : idleId;
      base.offsetX = -0.12 * (1 - u);
      base.rotationRad = -0.065 * (1 - u);
    }
    return base;
  }

  if (clip === 'die') {
    if (reducedMotion) {
      base.poseId = 'die';
      base.offsetX = -0.06;
      return base;
    }
    if (t < 0.22) {
      const u = easeOutCubic(t / 0.22);
      base.poseId = 'hurt';
      base.offsetX = -0.10 * u;
      base.rotationRad = -0.14 * u;
      base.offsetY = -0.03 * u;
      base.flashAlpha = t < 0.1 ? 0.45 * (1 - t / 0.1) : 0;
      base.flashColor = '#ff4438';
    } else {
      const u = easeOutCubic((t - 0.22) / 0.34);
      const bounce = t > 0.52 && t < 0.68 ? Math.sin(((t - 0.52) / 0.16) * Math.PI) * 0.015 : 0;
      base.poseId = 'die';
      base.offsetX = -0.06 * u;
      base.offsetY = 0.05 * (1 - u) + bounce;
      base.scaleY = 1 - 0.04 * (1 - u) + (bounce > 0 ? -0.03 : 0);
      base.scaleX = 1 + 0.03 * (1 - u);
    }
    return base;
  }

  // pickup: empty idle -> kneeling pickup reach -> grab glint -> spring rise into equipped idle
  const equippedIdle = mode === 'empty' ? 'idle_one_hand' : idleId;
  if (reducedMotion) {
    base.poseId = equippedIdle;
    return base;
  }
  if (t < 0.1) {
    const u = smoothstep(t / 0.1);
    base.poseId = 'idle_empty';
    base.offsetX = 0.04 * u;
    base.offsetY = -0.04 * u;
    base.rotationRad = 0.05 * u;
  } else if (t < 0.5) {
    const u = smoothstep((t - 0.1) / 0.26);
    base.poseId = 'pickup';
    base.offsetX = 0.05 * u;
    base.scaleY = 1 - 0.025 * Math.sin(u * Math.PI);
    if (t >= 0.33 && t <= 0.48) {
      base.vfxKind = 'pickup_glint';
      base.vfxProgress = clamp01((t - 0.33) / 0.15);
    }
  } else {
    const u = smoothstep((t - 0.5) / (dur - 0.5));
    base.poseId = equippedIdle;
    base.offsetX = 0.05 * (1 - u);
    base.offsetY = -0.05 * (1 - u) + 0.018 * Math.sin(u * Math.PI);
    base.scaleY = 1 + 0.025 * Math.sin(u * Math.PI);
  }
  return base;
}

const HYBRID_IMG_CACHE = new Map<string, HTMLImageElement>();
let FLASH_SCRATCH: HTMLCanvasElement | null = null;
let FLASH_CTX: CanvasRenderingContext2D | null = null;

function getFlashScratch(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  if (!FLASH_SCRATCH) {
    FLASH_SCRATCH = document.createElement('canvas');
    FLASH_CTX = FLASH_SCRATCH.getContext('2d');
  }
  if (!FLASH_CTX) return null;
  if (FLASH_SCRATCH.width < w || FLASH_SCRATCH.height < h) {
    FLASH_SCRATCH.width = Math.max(FLASH_SCRATCH.width, w);
    FLASH_SCRATCH.height = Math.max(FLASH_SCRATCH.height, h);
  }
  return { canvas: FLASH_SCRATCH, ctx: FLASH_CTX };
}

function resolvePoseUrl(relPath: string): string {
  const base = import.meta.env.BASE_URL || './';
  const prefix = base.endsWith('/') ? base : `${base}/`;
  return `${prefix}${relPath}`;
}

function getCachedImage(relPath: string): HTMLImageElement {
  const url = resolvePoseUrl(relPath);
  const existing = HYBRID_IMG_CACHE.get(url);
  if (existing) return existing;
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  HYBRID_IMG_CACHE.set(url, img);
  return img;
}

export function getHybridPoseImage(
  poseId: SorceressPoseId,
  character: HybridCharacterId = 'sorceress',
): HTMLImageElement {
  return getCachedImage(HYBRID_CHARACTER_CATALOG[character].poses[poseId].relPath);
}

export function preloadHybridCharacterPoses(character: HybridCharacterId): void {
  const entry = HYBRID_CHARACTER_CATALOG[character];
  for (const id of Object.keys(entry.poses) as SorceressPoseId[]) {
    getCachedImage(entry.poses[id].relPath);
  }
  for (const idleId of Object.keys(entry.idleLayers) as SorceressIdlePoseId[]) {
    for (const layer of entry.idleLayers[idleId]) {
      getCachedImage(layer.relPath);
    }
  }
}

export function preloadSorceressHybridPoses(): void {
  preloadHybridCharacterPoses('sorceress');
}

function isIdlePoseId(id: SorceressPoseId): id is SorceressIdlePoseId {
  return id === 'idle_one_hand' || id === 'idle_two_hand' || id === 'idle_empty';
}

function drawLayeredIdleTo2D(
  ctx: CanvasRenderingContext2D,
  character: HybridCharacterId,
  poseId: SorceressIdlePoseId,
  phaseRad: number,
  isWalk: boolean,
  dx: number,
  dy: number,
  scale: number,
): boolean {
  const layers = HYBRID_CHARACTER_CATALOG[character].idleLayers[poseId];
  const images: HTMLImageElement[] = [];
  for (const layer of layers) {
    const img = getCachedImage(layer.relPath);
    if (!img.complete || img.naturalWidth === 0) return false;
    images.push(img);
  }
  const transforms = evaluateIdleLayerTransforms(phaseRad, false, isWalk, character);
  const byId = new Map<SorceressIdleLayerId, IdleLayerMeta>();
  for (const layer of layers) byId.set(layer.id, layer);

  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i]!;
    const img = images[i]!;
    const tr = transforms[layer.id];
    let px: number;
    let py: number;
    let rot: number;
    if (layer.parent) {
      const pLayer = byId.get(layer.parent);
      const pTr = transforms[layer.parent];
      if (pLayer) {
        const cos = Math.cos(pTr.rotationRad);
        const sin = Math.sin(pTr.rotationRad);
        const kx = layer.pivotX - pLayer.pivotX;
        const ky = layer.pivotY - pLayer.pivotY;
        const worldKneeX = pLayer.pivotX + pTr.dx + kx * cos - ky * sin;
        const worldKneeY = pLayer.pivotY + pTr.dy + kx * sin + ky * cos;
        px = dx + worldKneeX * scale;
        py = dy + worldKneeY * scale;
        rot = pTr.rotationRad + tr.rotationRad;
      } else {
        px = dx + (layer.pivotX + tr.dx) * scale;
        py = dy + (layer.pivotY + tr.dy) * scale;
        rot = tr.rotationRad;
      }
    } else {
      px = dx + (layer.pivotX + tr.dx) * scale;
      py = dy + (layer.pivotY + tr.dy) * scale;
      rot = tr.rotationRad;
    }
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(rot);
    ctx.drawImage(
      img,
      (layer.x - layer.pivotX) * scale,
      (layer.y - layer.pivotY) * scale,
      layer.w * scale,
      layer.h * scale,
    );
    ctx.restore();
  }
  return true;
}

/**
 * Draws a live Slay-the-Spire × Darkest-Dungeon painted key pose + multi-layer idle puppet
 * and dynamic slash/arcane VFX anchored cleanly on the stone floor at `(rootX, groundY)`.
 */
export function drawHybridCharacterTo2D(
  ctx: CanvasRenderingContext2D,
  character: HybridCharacterId,
  sample: HybridPoseSample,
  rootX: number,
  groundY: number,
  standingHeightPx: number,
  flipX = false,
): boolean {
  const entry = HYBRID_CHARACTER_CATALOG[character];
  const meta = entry.poses[sample.poseId];
  const img = getCachedImage(meta.relPath);
  if (!img.complete || img.naturalWidth === 0) return false;

  const scale = standingHeightPx / entry.poses.idle_one_hand.h;
  const drawW = meta.w * scale;
  const drawH = meta.h * scale;
  const sign = flipX ? -1 : 1;

  const posX = rootX + sample.offsetX * standingHeightPx * sign;
  const posY = groundY - sample.offsetY * standingHeightPx;

  ctx.save();
  ctx.translate(posX, posY);
  if (flipX) ctx.scale(-1, 1);
  ctx.rotate(sample.rotationRad);
  ctx.scale(sample.scaleX, sample.scaleY);

  // Subtle ambient violet arcane rim aura behind/around casting hand (Sorceress only)
  if (
    entry.hasArcaneHandAura &&
    (sample.poseId === 'idle_one_hand' || sample.poseId === 'idle_empty' || sample.poseId === 'attack_empty')
  ) {
    const glowAlpha = 0.14 + 0.1 * sample.ambientPulse;
    const gx = drawW * (sample.poseId === 'attack_empty' ? 0.44 : -0.22);
    const gy = -drawH * 0.78;
    const g = ctx.createRadialGradient(gx, gy, 2, gx, gy, standingHeightPx * 0.2);
    g.addColorStop(0, `rgba(196, 108, 255, ${glowAlpha.toFixed(3)})`);
    g.addColorStop(1, 'rgba(158, 60, 232, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(gx - standingHeightPx * 0.22, gy - standingHeightPx * 0.22, standingHeightPx * 0.44, standingHeightPx * 0.44);
  }

  const dx = -drawW * meta.anchorX;
  const dy = -drawH * meta.anchorY;
  const drewLayered =
    sample.useLayeredIdle &&
    isIdlePoseId(sample.poseId) &&
    drawLayeredIdleTo2D(ctx, character, sample.poseId, sample.idlePhaseRad, sample.isWalk, dx, dy, scale);
  if (!drewLayered) {
    ctx.drawImage(img, dx, dy, drawW, drawH);
  }

  // Crisp Slay-the-Spire white/crimson hurt flash masked strictly to the character silhouette
  if (sample.flashAlpha > 0.01) {
    const iw = Math.max(1, Math.ceil(drawW));
    const ih = Math.max(1, Math.ceil(drawH));
    const scratch = getFlashScratch(iw, ih);
    if (scratch) {
      const sctx = scratch.ctx;
      sctx.save();
      sctx.globalCompositeOperation = 'source-over';
      sctx.clearRect(0, 0, iw, ih);
      sctx.drawImage(img, 0, 0, iw, ih);
      sctx.globalCompositeOperation = 'source-in';
      sctx.fillStyle = sample.flashColor;
      sctx.fillRect(0, 0, iw, ih);
      sctx.restore();

      ctx.save();
      ctx.globalAlpha = sample.flashAlpha;
      ctx.drawImage(scratch.canvas, 0, 0, iw, ih, dx, dy, drawW, drawH);
      ctx.restore();
    }
  }
  ctx.restore();

  // Live animated Slash Arc / Arcane Wave / Pickup Glint VFX
  if (sample.vfxKind !== 'none' && sample.vfxProgress > 0 && sample.vfxProgress < 1) {
    drawHybridVfx(ctx, sample.vfxKind, sample.vfxProgress, posX, posY, standingHeightPx, sign);
  }
  return true;
}

export function drawSorceressHybridTo2D(
  ctx: CanvasRenderingContext2D,
  sample: HybridPoseSample,
  rootX: number,
  groundY: number,
  standingHeightPx: number,
  flipX = false,
): boolean {
  return drawHybridCharacterTo2D(ctx, 'sorceress', sample, rootX, groundY, standingHeightPx, flipX);
}

function drawHybridVfx(
  ctx: CanvasRenderingContext2D,
  kind: Exclude<HybridPoseSample['vfxKind'], 'none'>,
  p: number,
  rootX: number,
  groundY: number,
  h: number,
  sign: number,
): void {
  const alpha = p < 0.25 ? p / 0.25 : 1 - (p - 0.25) / 0.75;
  if (alpha <= 0.01) return;

  ctx.save();
  ctx.translate(rootX, groundY - h * 0.48);
  if (sign < 0) ctx.scale(-1, 1);

  if (kind === 'slash_1h' || kind === 'slash_2h') {
    const heavy = kind === 'slash_2h';
    const cx = h * 0.24;
    const cy = h * 0.02;
    const outerR = h * (heavy ? 0.68 : 0.6);
    const thickness = h * (heavy ? 0.16 : 0.12) * (1 - p * 0.3);
    const a0 = -Math.PI * 0.54 + p * 0.34;
    const a1 = Math.PI * 0.32 + p * 0.16;
    const steps = 20;

    // Tapered razor-sharp crescent polygon (needle-sharp tail & leading tip, broad glowing belly)
    const drawCrescent = (rOut: number, maxThick: number) => {
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const ang = a0 + (a1 - a0) * u;
        const x = cx + Math.cos(ang) * rOut;
        const y = cy + Math.sin(ang) * rOut;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      for (let i = steps; i >= 0; i--) {
        const u = i / steps;
        const ang = a0 + (a1 - a0) * u;
        const taper = Math.sin(Math.pow(u, 0.72) * Math.PI);
        const rIn = rOut - maxThick * taper;
        ctx.lineTo(cx + Math.cos(ang) * rIn, cy + Math.sin(ang) * rIn);
      }
      ctx.closePath();
      ctx.fill();
    };

    const grad = ctx.createLinearGradient(
      cx + Math.cos(a0) * outerR,
      cy + Math.sin(a0) * outerR,
      cx + Math.cos(a1) * outerR,
      cy + Math.sin(a1) * outerR,
    );
    grad.addColorStop(0, heavy ? 'rgba(255, 86, 28, 0)' : 'rgba(158, 60, 232, 0)');
    grad.addColorStop(0.55, heavy ? 'rgba(255, 118, 42, 0.85)' : 'rgba(196, 86, 255, 0.82)');
    grad.addColorStop(1, 'rgba(255, 244, 214, 0.95)');

    ctx.globalAlpha = alpha * 0.9;
    ctx.fillStyle = grad;
    drawCrescent(outerR, thickness);

    // Hot white-gold razor edge inside the crescent
    ctx.globalAlpha = alpha * 0.95;
    ctx.fillStyle = '#fff7e4';
    drawCrescent(outerR * 1.005, thickness * 0.34);

    // Flying embers/sparks along the leading edge
    for (let i = 0; i < 7; i++) {
      const ang = a1 - i * 0.14;
      const dist = outerR * (0.94 + ((i * 37) % 10) * 0.028 + p * 0.2);
      const sx = cx + Math.cos(ang) * dist;
      const sy = cy + Math.sin(ang) * dist;
      ctx.globalAlpha = alpha * (1 - i * 0.11);
      ctx.fillStyle = i % 2 === 0 ? '#ffe08a' : '#d882ff';
      ctx.beginPath();
      ctx.arc(sx, sy, h * (0.013 - i * 0.0012), 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (kind === 'arcane_blast') {
    const reach = h * (0.45 + p * 0.52);
    const g = ctx.createRadialGradient(reach, -h * 0.12, h * 0.03, reach, -h * 0.12, h * 0.32);
    g.addColorStop(0, `rgba(255, 232, 255, ${(alpha * 0.95).toFixed(3)})`);
    g.addColorStop(0.45, `rgba(178, 68, 255, ${(alpha * 0.72).toFixed(3)})`);
    g.addColorStop(1, 'rgba(92, 18, 164, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(reach, -h * 0.12, h * 0.32, 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === 'pickup_glint') {
    const gx = h * 0.38;
    const gy = h * 0.42;
    const sz = h * (0.14 * Math.sin(p * Math.PI));
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = '#ffe9a8';
    ctx.lineWidth = Math.max(2, h * 0.012);
    ctx.beginPath();
    ctx.moveTo(gx - sz, gy);
    ctx.lineTo(gx + sz, gy);
    ctx.moveTo(gx, gy - sz);
    ctx.lineTo(gx, gy + sz);
    ctx.stroke();
  }

  ctx.restore();
}
