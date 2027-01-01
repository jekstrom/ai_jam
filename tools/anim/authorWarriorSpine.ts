/**
 * Reproducible Spine-2D Character Authoring Pipeline — Warrior (Brannoc the Grim).
 *
 * Implements Stages 4 & 5 of docs/ANIMATION_ARCHITECTURE.md:
 * - Triangulated Linear Blend Skinning (LBS) meshes for continuous legs (leg_front, leg_back),
 *   continuous arms (arm_r, arm_l), 4-bone flowing cloak (cloak_back), and 2-bone mane (hair_back)
 * - Analytical 2-bone IK on both legs (bendDirection = +1 -> knees strictly forward, 0.00px foot slide)
 * - Deterministic spring-damper physics on cloak_0..3 and hair_0..1
 * - Locked sword_r socket + offhand sword_l two-hand grip socket + open/grip hand swaps
 * - Additive vfx_slash slot toggled via clip.slots timeline + built-in impact hitstop
 * - All 6 clips matching docs/concepts/poses/warrior/{idle,walk,attack,pickup,hurt,die}.jpg
 *
 * Usage: node tools/anim/authorWarriorSpine.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClipSchema, type ClipDefinition } from '../../src/anim/clipSchema.ts';
import { RigSchema, type RigDefinition, type RigMesh } from '../../src/anim/rigSchema.ts';
import { compileClip, compileRig } from '../../src/anim/solver.ts';
import { validateClip, validateRig } from '../../src/anim/validate.ts';
import type { SpriteAtlas } from '../../src/assets/schemas.ts';

interface RowBand {
  /** Normalized image V in [0..1] from top (0) to bottom (1). */
  v: number;
  weights: Array<{ bone: string; weight: number }>;
}

/**
 * Build a clean grid triangle mesh over a rectangular part frame (w x h) with attachment pivot (pivotX, pivotY).
 * Vertices are emitted in attachment-local rig pixels (+x right, +y up) and UVs in [0..1] inside the atlas frame.
 */
export function buildVerticalMesh(
  w: number,
  h: number,
  pivotX: number,
  pivotY: number,
  rows: readonly RowBand[],
  cols = 3,
): RigMesh {
  const vertices: number[] = [];
  const uvs: number[] = [];
  const weights: Array<Array<{ bone: string; weight: number }>> = [];
  const triangles: number[] = [];

  for (let r = 0; r < rows.length; r++) {
    const band = rows[r];
    const imgY = band.v * h;
    const rigY = Math.round((pivotY - imgY) * 100) / 100;
    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1);
      const imgX = u * w;
      const rigX = Math.round((imgX - pivotX) * 100) / 100;
      vertices.push(rigX, rigY);
      uvs.push(Math.round(u * 10000) / 10000, Math.round(band.v * 10000) / 10000);
      weights.push(band.weights.map((inf) => ({ bone: inf.bone, weight: inf.weight })));
    }
  }

  for (let r = 0; r < rows.length - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const i00 = r * cols + c;
      const i10 = i00 + 1;
      const i01 = (r + 1) * cols + c;
      const i11 = i01 + 1;
      triangles.push(i00, i10, i11, i00, i11, i01);
    }
  }

  return { vertices, uvs, triangles, weights };
}

/**
 * Build a smooth diagonal-flowing mesh (e.g. sweeping cloak or windswept hair mane)
 * whose bone weights interpolate along a 1D parametric axis from anchor (top-right) to trailing tip (bottom-left).
 */
export function buildChainMesh(
  w: number,
  h: number,
  pivotX: number,
  pivotY: number,
  boneChain: readonly string[],
  anchorU: number,
  anchorV: number,
  tipU: number,
  tipV: number,
  rows = 6,
  cols = 4,
): RigMesh {
  const vertices: number[] = [];
  const uvs: number[] = [];
  const weights: Array<Array<{ bone: string; weight: number }>> = [];
  const triangles: number[] = [];

  const dx = tipU - anchorU;
  const dy = tipV - anchorV;
  const lenSq = Math.max(1e-6, dx * dx + dy * dy);
  const segCount = Math.max(1, boneChain.length - 1);

  for (let r = 0; r < rows; r++) {
    const v = r / (rows - 1);
    const rigY = Math.round((pivotY - v * h) * 100) / 100;
    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1);
      const rigX = Math.round((u * w - pivotX) * 100) / 100;
      vertices.push(rigX, rigY);
      uvs.push(Math.round(u * 10000) / 10000, Math.round(v * 10000) / 10000);

      const tRaw = ((u - anchorU) * dx + (v - anchorV) * dy) / lenSq;
      const t = Math.max(0, Math.min(1, tRaw));
      const pos = t * segCount;
      const i0 = Math.min(segCount - 1, Math.floor(pos));
      const frac = Math.max(0, Math.min(1, pos - i0));
      const w0 = Math.round((1 - frac) * 1000) / 1000;
      const w1 = Math.round((1 - w0) * 1000) / 1000;
      if (w0 <= 0.001) {
        weights.push([{ bone: boneChain[i0 + 1], weight: 1 }]);
      } else if (w1 <= 0.001) {
        weights.push([{ bone: boneChain[i0], weight: 1 }]);
      } else {
        weights.push([
          { bone: boneChain[i0], weight: w0 },
          { bone: boneChain[i0 + 1], weight: w1 },
        ]);
      }
    }
  }

  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const i00 = r * cols + c;
      const i10 = i00 + 1;
      const i01 = (r + 1) * cols + c;
      const i11 = i01 + 1;
      triangles.push(i00, i10, i11, i00, i11, i01);
    }
  }

  return { vertices, uvs, triangles, weights };
}

export function buildWarriorSpineRig(atlas: SpriteAtlas): RigDefinition {
  const f = (name: string) => {
    const frame = atlas.frames[name];
    if (!frame) throw new Error(`Missing atlas frame "${name}" in warrior_spine_atlas`);
    return frame;
  };

  const legF = f('leg_front'); // 90x258
  const armRF = f('arm_r'); // 81x182
  const armLF = f('arm_l'); // 67x176
  const cloakF = f('cloak_back'); // 226x308
  const hairF = f('hair_back'); // 128x128

  // Exact anatomical pivots measured directly from extracted PNGs (top-left origin, y down).
  const legPivotX = 34;
  const legPivotY = 36;
  const armRPivotX = 36;
  const armRPivotY = 30;
  const armLPivotX = 32;
  const armLPivotY = 28;
  const cloakPivotX = 198;
  const cloakPivotY = 28;
  const hairPivotX = 96;
  const hairPivotY = 34;

  // Ground line in rig space is y = 0 (boot soles touch y = 0 cleanly!).
  // Leg ankle sits 24px above boot sole (y = 24), knee at +106px (y = 130), hip at +90px (y = 220).
  const legFrontMesh = buildVerticalMesh(
    legF.w,
    legF.h,
    legPivotX,
    legPivotY,
    [
      { v: 0.0, weights: [{ bone: 'thigh_r', weight: 1 }] },
      { v: 0.28, weights: [{ bone: 'thigh_r', weight: 1 }] },
      { v: 0.42, weights: [{ bone: 'thigh_r', weight: 0.78 }, { bone: 'shin_r', weight: 0.22 }] },
      { v: 0.50, weights: [{ bone: 'thigh_r', weight: 0.5 }, { bone: 'shin_r', weight: 0.5 }] },
      { v: 0.58, weights: [{ bone: 'thigh_r', weight: 0.22 }, { bone: 'shin_r', weight: 0.78 }] },
      { v: 0.64, weights: [{ bone: 'shin_r', weight: 1 }] },
      { v: 0.85, weights: [{ bone: 'shin_r', weight: 1 }] },
      { v: 0.91, weights: [{ bone: 'shin_r', weight: 0.35 }, { bone: 'foot_r', weight: 0.65 }] },
      { v: 1.0, weights: [{ bone: 'foot_r', weight: 1 }] },
    ],
    4,
  );

  const legBackMesh = buildVerticalMesh(
    legF.w,
    legF.h,
    legPivotX,
    legPivotY,
    [
      { v: 0.0, weights: [{ bone: 'thigh_l', weight: 1 }] },
      { v: 0.28, weights: [{ bone: 'thigh_l', weight: 1 }] },
      { v: 0.42, weights: [{ bone: 'thigh_l', weight: 0.78 }, { bone: 'shin_l', weight: 0.22 }] },
      { v: 0.50, weights: [{ bone: 'thigh_l', weight: 0.5 }, { bone: 'shin_l', weight: 0.5 }] },
      { v: 0.58, weights: [{ bone: 'thigh_l', weight: 0.22 }, { bone: 'shin_l', weight: 0.78 }] },
      { v: 0.64, weights: [{ bone: 'shin_l', weight: 1 }] },
      { v: 0.85, weights: [{ bone: 'shin_l', weight: 1 }] },
      { v: 0.91, weights: [{ bone: 'shin_l', weight: 0.35 }, { bone: 'foot_l', weight: 0.65 }] },
      { v: 1.0, weights: [{ bone: 'foot_l', weight: 1 }] },
    ],
    4,
  );

  const armRMesh = buildVerticalMesh(
    armRF.w,
    armRF.h,
    armRPivotX,
    armRPivotY,
    [
      { v: 0.0, weights: [{ bone: 'upper_arm_r', weight: 1 }] },
      { v: 0.38, weights: [{ bone: 'upper_arm_r', weight: 1 }] },
      { v: 0.47, weights: [{ bone: 'upper_arm_r', weight: 0.76 }, { bone: 'forearm_r', weight: 0.24 }] },
      { v: 0.54, weights: [{ bone: 'upper_arm_r', weight: 0.5 }, { bone: 'forearm_r', weight: 0.5 }] },
      { v: 0.62, weights: [{ bone: 'upper_arm_r', weight: 0.24 }, { bone: 'forearm_r', weight: 0.76 }] },
      { v: 0.72, weights: [{ bone: 'forearm_r', weight: 1 }] },
      { v: 1.0, weights: [{ bone: 'forearm_r', weight: 1 }] },
    ],
    4,
  );

  const armLMesh = buildVerticalMesh(
    armLF.w,
    armLF.h,
    armLPivotX,
    armLPivotY,
    [
      { v: 0.0, weights: [{ bone: 'upper_arm_l', weight: 1 }] },
      { v: 0.38, weights: [{ bone: 'upper_arm_l', weight: 1 }] },
      { v: 0.47, weights: [{ bone: 'upper_arm_l', weight: 0.76 }, { bone: 'forearm_l', weight: 0.24 }] },
      { v: 0.54, weights: [{ bone: 'upper_arm_l', weight: 0.5 }, { bone: 'forearm_l', weight: 0.5 }] },
      { v: 0.62, weights: [{ bone: 'upper_arm_l', weight: 0.24 }, { bone: 'forearm_l', weight: 0.76 }] },
      { v: 0.72, weights: [{ bone: 'forearm_l', weight: 1 }] },
      { v: 1.0, weights: [{ bone: 'forearm_l', weight: 1 }] },
    ],
    4,
  );

  const cloakMesh = buildChainMesh(
    cloakF.w,
    cloakF.h,
    cloakPivotX,
    cloakPivotY,
    ['torso', 'cape_0', 'cape_1', 'cape_2', 'cape_3'],
    0.88,
    0.09,
    0.18,
    0.95,
    7,
    5,
  );

  const hairMesh = buildChainMesh(
    hairF.w,
    hairF.h,
    hairPivotX,
    hairPivotY,
    ['head', 'hair_0', 'hair_1'],
    0.78,
    0.25,
    0.14,
    0.88,
    5,
    4,
  );

  return RigSchema.parse({
    schemaVersion: 1,
    id: 'warrior_spine',
    pixelsPerUnit: 1,
    atlasId: 'warrior_spine_atlas',
    bones: [
      // Root on the stone floor directly between boots (y = 0)
      { name: 'root', parent: null, x: 0, y: 0, rotation: 0, length: 0 },

      // Core body hierarchy
      { name: 'pelvis', parent: 'root', x: 0, y: 226, rotation: 0, length: 36 },
      { name: 'torso', parent: 'pelvis', x: 4, y: 22, rotation: -6, length: 130 },
      { name: 'neck', parent: 'torso', x: -30, y: 118, rotation: 6, length: 16 },
      { name: 'head', parent: 'neck', x: 8, y: 4, rotation: 0, length: 82 },

      // Secondary physics hair mane behind skull (2-segment chain)
      { name: 'hair_0', parent: 'head', x: -12, y: 54, rotation: -145, length: 48 },
      { name: 'hair_1', parent: 'hair_0', x: 48, y: 0, rotation: 8, length: 54 },

      // Secondary physics crimson battle cloak (4-segment chain from rear shoulder clasp)
      { name: 'cape_0', parent: 'torso', x: -48, y: 110, rotation: -124, length: 76 },
      { name: 'cape_1', parent: 'cape_0', x: 76, y: 0, rotation: 2, length: 78 },
      { name: 'cape_2', parent: 'cape_1', x: 78, y: 0, rotation: 3, length: 78 },
      { name: 'cape_3', parent: 'cape_2', x: 78, y: 0, rotation: 3, length: 76 },

      // Right shoulder pauldron occluder (tracks 48% of upper_arm_r rotation)
      { name: 'pauldron_r', parent: 'torso', x: -44, y: 104, rotation: 6, length: 48 },

      // Foreground weapon arm (Right arm: shoulder -> elbow -> wrist/hand)
      { name: 'upper_arm_r', parent: 'torso', x: -46, y: 94, rotation: 6, length: 69 },
      { name: 'forearm_r', parent: 'upper_arm_r', x: -10, y: -68, rotation: 0, length: 80 },
      { name: 'hand_r', parent: 'forearm_r', x: 24, y: -76, rotation: 0, length: 34 },

      // Background offhand arm (tucked cleanly behind chest with uniform 0.94 scale so 2H IK is exact!)
      { name: 'upper_arm_l', parent: 'torso', x: -4, y: 86, rotation: 18, scaleX: 0.94, scaleY: 0.94, length: 64 },
      { name: 'forearm_l', parent: 'upper_arm_l', x: -9, y: -66, rotation: 0, length: 74 },
      { name: 'hand_l', parent: 'forearm_l', x: 16, y: -74, rotation: 0, length: 32 },

      // Foreground right leg (hip -> knee -> ankle/boot)
      { name: 'thigh_r', parent: 'pelvis', x: 14, y: -6, rotation: 0, length: 90 },
      { name: 'shin_r', parent: 'thigh_r', x: 5, y: -90, rotation: 0, length: 106 },
      { name: 'foot_r', parent: 'shin_r', x: -1, y: -106, rotation: 0, length: 42 },

      // Background left leg (hip -> knee -> ankle/boot)
      { name: 'thigh_l', parent: 'pelvis', x: -14, y: -6, rotation: 0, length: 90 },
      { name: 'shin_l', parent: 'thigh_l', x: 5, y: -90, rotation: 0, length: 106 },
      { name: 'foot_l', parent: 'shin_l', x: -1, y: -106, rotation: 0, length: 42 },

      // Grounded 2-bone IK foot targets (parented to root -> 0.00px foot slide!)
      { name: 'ik_foot_r', parent: 'root', x: 30, y: 24, rotation: 0, length: 18 },
      { name: 'ik_foot_l', parent: 'root', x: -30, y: 24, rotation: 0, length: 18 },

      // Additive slash VFX anchor
      { name: 'vfx_anchor', parent: 'torso', x: 102, y: 48, rotation: 0, length: 0 },
    ],
    constraints: [
      { kind: 'copyRotation', bone: 'pauldron_r', target: 'upper_arm_r', mix: 0.48, offset: 0 },
      // 2-bone leg IK: bendDirection = +1 puts knees strictly forward (+x) and bends shins backward (-x)!
      {
        kind: 'ik',
        upper: 'thigh_r',
        lower: 'shin_r',
        effector: 'foot_r',
        target: 'ik_foot_r',
        mix: 1,
        bendDirection: 1,
        matchTargetRotation: true,
      },
      {
        kind: 'ik',
        upper: 'thigh_l',
        lower: 'shin_l',
        effector: 'foot_l',
        target: 'ik_foot_l',
        mix: 1,
        bendDirection: 1,
        matchTargetRotation: true,
      },
      // Spring-damper physics on crimson battle cloak (progressive whip down the 4 segments)
      {
        kind: 'physics',
        bone: 'cape_0',
        inertia: 0.45,
        strength: 38,
        damping: 6.2,
        gravity: 14,
        wind: 3.5,
        windFrequencyHz: 0.65,
        windPhase: 0.0,
        limitDeg: 22,
        mix: 1,
      },
      {
        kind: 'physics',
        bone: 'cape_1',
        inertia: 0.75,
        strength: 28,
        damping: 5.0,
        gravity: 14,
        wind: 5.5,
        windFrequencyHz: 0.65,
        windPhase: 0.85,
        limitDeg: 28,
        mix: 1,
      },
      {
        kind: 'physics',
        bone: 'cape_2',
        inertia: 1.05,
        strength: 22,
        damping: 4.3,
        gravity: 13,
        wind: 7.5,
        windFrequencyHz: 0.65,
        windPhase: 1.7,
        limitDeg: 34,
        mix: 1,
      },
      {
        kind: 'physics',
        bone: 'cape_3',
        inertia: 1.35,
        strength: 18,
        damping: 3.8,
        gravity: 12,
        wind: 9.5,
        windFrequencyHz: 0.65,
        windPhase: 2.55,
        limitDeg: 40,
        mix: 1,
      },
      // Spring-damper physics on barbarian mane behind skull
      {
        kind: 'physics',
        bone: 'hair_0',
        inertia: 0.55,
        strength: 42,
        damping: 6.0,
        gravity: 10,
        wind: 4.0,
        windFrequencyHz: 0.85,
        windPhase: 0.4,
        limitDeg: 18,
        mix: 1,
      },
      {
        kind: 'physics',
        bone: 'hair_1',
        inertia: 0.95,
        strength: 28,
        damping: 4.6,
        gravity: 10,
        wind: 6.5,
        windFrequencyHz: 0.85,
        windPhase: 1.3,
        limitDeg: 28,
        mix: 1,
      },
    ],
    // Strict back-to-front draw order!
    slots: [
      { name: 'cloak_back', bone: 'torso', attachment: 'default', blendMode: 'normal' },
      { name: 'hair_back', bone: 'head', attachment: 'default', blendMode: 'normal' },
      { name: 'arm_l', bone: 'upper_arm_l', attachment: 'default', blendMode: 'normal' },
      { name: 'hand_l', bone: 'hand_l', attachment: 'grip', blendMode: 'normal' },
      { name: 'leg_back', bone: 'thigh_l', attachment: 'default', blendMode: 'normal' },
      { name: 'torso', bone: 'torso', attachment: 'default', blendMode: 'normal' },
      { name: 'leg_front', bone: 'thigh_r', attachment: 'default', blendMode: 'normal' },
      { name: 'kilt', bone: 'pelvis', attachment: 'default', blendMode: 'normal' },
      { name: 'head', bone: 'head', attachment: 'default', blendMode: 'normal' },
      { name: 'arm_r', bone: 'upper_arm_r', attachment: 'default', blendMode: 'normal' },
      { name: 'oath', bone: 'hand_r', attachment: 'default', blendMode: 'normal' },
      { name: 'hand_r', bone: 'hand_r', attachment: 'grip', blendMode: 'normal' },
      { name: 'pauldron_r', bone: 'pauldron_r', attachment: 'default', blendMode: 'normal' },
      { name: 'vfx_slash', bone: 'vfx_anchor', attachment: null, blendMode: 'additive' },
    ],
    attachments: {
      cloak_back: {
        default: {
          part: 'warrior_spine/cloak_back',
          x: -46,
          y: 112,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          pivotX: cloakPivotX,
          pivotY: cloakPivotY,
          mesh: cloakMesh,
        },
      },
      hair_back: {
        default: {
          part: 'warrior_spine/hair_back',
          x: -12,
          y: 56,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          pivotX: hairPivotX,
          pivotY: hairPivotY,
          mesh: hairMesh,
        },
      },
      arm_l: {
        default: {
          part: 'warrior_spine/arm_l',
          x: 0,
          y: 0,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          pivotX: armLPivotX,
          pivotY: armLPivotY,
          mesh: armLMesh,
        },
      },
      hand_l: {
        grip: {
          part: 'warrior_spine/hand_l_grip',
          x: 2,
          y: 4,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          pivotX: 18,
          pivotY: 8,
        },
        open: {
          part: 'warrior_spine/hand_l_open',
          x: 2,
          y: 4,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          pivotX: 14,
          pivotY: 8,
        },
      },
      leg_back: {
        default: {
          part: 'warrior_spine/leg_back',
          x: 0,
          y: 0,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          pivotX: legPivotX,
          pivotY: legPivotY,
          mesh: legBackMesh,
        },
      },
      torso: {
        default: {
          part: 'warrior_spine/torso',
          x: 0,
          y: 0,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          pivotX: 74,
          pivotY: 146,
        },
      },
      leg_front: {
        default: {
          part: 'warrior_spine/leg_front',
          x: 0,
          y: 0,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          pivotX: legPivotX,
          pivotY: legPivotY,
          mesh: legFrontMesh,
        },
      },
      kilt: {
        default: {
          part: 'warrior_spine/kilt',
          x: -2,
          y: 4,
          rotation: 0,
          scaleX: 1.08,
          scaleY: 1.06,
          pivotX: 62,
          pivotY: 42,
        },
      },
      head: {
        default: {
          part: 'warrior_spine/head',
          x: 0,
          y: 0,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          pivotX: 34,
          pivotY: 96,
        },
      },
      arm_r: {
        default: {
          part: 'warrior_spine/arm_r',
          x: 0,
          y: 0,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          pivotX: armRPivotX,
          pivotY: armRPivotY,
          mesh: armRMesh,
        },
      },
      // Pip the Sword: vertical blade pointing UP (+y) at rest, grip pivot at (34, 214), rotated -68 deg so blade aims heroic forward-up!
      oath: {
        default: {
          part: 'warrior_spine/oath',
          x: 10,
          y: -12,
          rotation: -68,
          scaleX: 1,
          scaleY: 1,
          pivotX: 34,
          pivotY: 214,
        },
      },
      hand_r: {
        grip: {
          part: 'warrior_spine/hand_r_grip',
          x: 2,
          y: 4,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          pivotX: 20,
          pivotY: 8,
        },
        open: {
          part: 'warrior_spine/hand_r_open',
          x: 2,
          y: 4,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          pivotX: 14,
          pivotY: 8,
        },
      },
      pauldron_r: {
        default: {
          part: 'warrior_spine/pauldron_r',
          x: 0,
          y: 0,
          rotation: 0,
          scaleX: 1,
          scaleY: 1,
          pivotX: 46,
          pivotY: 48,
        },
      },
      vfx_slash: {
        slash: {
          part: 'warrior_spine/vfx_slash',
          x: 0,
          y: 0,
          rotation: -14,
          scaleX: 1.25,
          scaleY: 1.25,
          pivotX: 108,
          pivotY: 128,
        },
      },
    },
    skins: {
      default: {
        pauldron_r: 'default',
        cloak_back: 'default',
      },
      unarmored: {
        pauldron_r: null,
        cloak_back: 'default',
      },
      cloak_only: {
        pauldron_r: null,
        cloak_back: 'default',
      },
    },
    sockets: {
      // Locked main Pip grip socket inside right fist (matches oath attachment offset & angle!)
      sword_r: { bone: 'hand_r', x: 10, y: -12, rotation: -68, locked: true, part: 'warrior_spine/oath' },
      // Offhand lower-hilt grip socket on Pip for two-hand IK stance!
      sword_l: { bone: 'hand_r', x: -10, y: -22, rotation: -68, locked: false },
      grip_l: { bone: 'hand_l', x: 8, y: -12, rotation: 0, locked: false },
    },
  });
}

export function buildWarriorSpineClips(rigDef: RigDefinition): Record<string, ClipDefinition> {
  const rig = compileRig(rigDef);

  // 1. IDLE (2.0s seamless loop): Heroic grounded combat breathing matching docs/concepts/poses/warrior/idle.jpg
  // Feet locked via 2-bone IK at (x = +34, -34, y = 24 -> 0.00px foot slide!).
  // Chest expands, right weapon arm holds Pip forward-up clear of legs, offhand fist raised in guard, cloak & hair breathe via physics!
  const idle = ClipSchema.parse({
    schemaVersion: 1,
    id: 'idle',
    rigId: 'warrior_spine',
    duration: 2.0,
    loop: true,
    bones: {
      pelvis: {
        translate: [
          { time: 0.0, x: 0, y: -10, easing: 'sineInOut' },
          { time: 1.0, x: 2, y: -15, easing: 'sineInOut' },
          { time: 2.0, x: 0, y: -10, easing: 'linear' },
        ],
        rotate: [
          { time: 0.0, value: 0, easing: 'sineInOut' },
          { time: 1.0, value: -1.5, easing: 'sineInOut' },
          { time: 2.0, value: 0, easing: 'linear' },
        ],
      },
      torso: {
        rotate: [
          { time: 0.0, value: 2, easing: 'sineInOut' },
          { time: 1.0, value: -2, easing: 'sineInOut' },
          { time: 2.0, value: 2, easing: 'linear' },
        ],
        scale: [
          { time: 0.0, x: 1.0, y: 1.0, easing: 'sineInOut' },
          { time: 1.0, x: 1.018, y: 1.022, easing: 'sineInOut' },
          { time: 2.0, x: 1.0, y: 1.0, easing: 'linear' },
        ],
      },
      head: {
        rotate: [
          { time: 0.0, value: -1, easing: 'sineInOut' },
          { time: 1.0, value: 2.5, easing: 'sineInOut' },
          { time: 2.0, value: -1, easing: 'linear' },
        ],
      },
      // Foreground weapon arm holds Pip boldly forward-up clear of knees (matching docs/concepts/poses/warrior/idle.jpg!)
      upper_arm_r: {
        rotate: [
          { time: 0.0, value: 24, easing: 'sineInOut' },
          { time: 1.0, value: 20, easing: 'sineInOut' },
          { time: 2.0, value: 24, easing: 'linear' },
        ],
      },
      forearm_r: {
        rotate: [
          { time: 0.0, value: 38, easing: 'sineInOut' },
          { time: 1.0, value: 44, easing: 'sineInOut' },
          { time: 2.0, value: 38, easing: 'linear' },
        ],
      },
      hand_r: {
        rotate: [
          { time: 0.0, value: -20, easing: 'sineInOut' },
          { time: 1.0, value: -16, easing: 'sineInOut' },
          { time: 2.0, value: -20, easing: 'linear' },
        ],
      },
      // Offhand left arm raised in tight barbarian guard fist
      upper_arm_l: {
        rotate: [
          { time: 0.0, value: 24, easing: 'sineInOut' },
          { time: 1.0, value: 30, easing: 'sineInOut' },
          { time: 2.0, value: 24, easing: 'linear' },
        ],
      },
      forearm_l: {
        rotate: [
          { time: 0.0, value: 52, easing: 'sineInOut' },
          { time: 1.0, value: 58, easing: 'sineInOut' },
          { time: 2.0, value: 52, easing: 'linear' },
        ],
      },
      // Planted wide heroic battle stance (0.00px foot slide!)
      ik_foot_r: {
        translate: [
          { time: 0.0, x: 18, y: 0, easing: 'linear' },
          { time: 2.0, x: 18, y: 0, easing: 'linear' },
        ],
      },
      ik_foot_l: {
        translate: [
          { time: 0.0, x: -24, y: 0, easing: 'linear' },
          { time: 2.0, x: -24, y: 0, easing: 'linear' },
        ],
      },
    },
  });

  // 2. WALK (0.80s seamless 8-beat Richard Williams Contact -> Down -> Passing -> Up stride!):
  // Driven 100% by 2-bone leg IK so knees bend strictly forward (+x), shins fold smoothly backward (-x),
  // foreground leg crosses cleanly OVER background leg on Passing, BOTH boots point forward-right, and ZERO crab walk!
  const walk = ClipSchema.parse({
    schemaVersion: 1,
    id: 'walk',
    rigId: 'warrior_spine',
    duration: 0.8,
    loop: true,
    bones: {
      pelvis: {
        translate: [
          { time: 0.0, x: 0, y: -14, easing: 'quadOut' }, // R heel strike, L toe-off (Contact)
          { time: 0.1, x: 2, y: -22, easing: 'sineInOut' }, // Down (weight absorption)
          { time: 0.2, x: 0, y: -10, easing: 'sineInOut' }, // Passing (R planted, L swinging through!)
          { time: 0.3, x: -2, y: -6, easing: 'quadIn' }, // High point (Up)
          { time: 0.4, x: 0, y: -14, easing: 'quadOut' }, // L heel strike, R toe-off (Contact 2)
          { time: 0.5, x: 2, y: -22, easing: 'sineInOut' }, // Down 2
          { time: 0.6, x: 0, y: -10, easing: 'sineInOut' }, // Passing 2 (L planted, R swinging through OVER L!)
          { time: 0.7, x: -2, y: -6, easing: 'quadIn' }, // High point 2
          { time: 0.8, x: 0, y: -14, easing: 'linear' },
        ],
        rotate: [
          { time: 0.0, value: -3, easing: 'sineInOut' },
          { time: 0.2, value: -1, easing: 'sineInOut' },
          { time: 0.4, value: -3, easing: 'sineInOut' },
          { time: 0.6, value: -1, easing: 'sineInOut' },
          { time: 0.8, value: -3, easing: 'linear' },
        ],
      },
      torso: {
        rotate: [
          { time: 0.0, value: -8, easing: 'sineInOut' },
          { time: 0.2, value: -5, easing: 'sineInOut' },
          { time: 0.4, value: -9, easing: 'sineInOut' },
          { time: 0.6, value: -5, easing: 'sineInOut' },
          { time: 0.8, value: -8, easing: 'linear' },
        ],
      },
      head: {
        rotate: [
          { time: 0.0, value: 6, easing: 'sineInOut' },
          { time: 0.2, value: 3, easing: 'sineInOut' },
          { time: 0.4, value: 6, easing: 'sineInOut' },
          { time: 0.6, value: 3, easing: 'sineInOut' },
          { time: 0.8, value: 6, easing: 'linear' },
        ],
      },
      // Foreground right leg IK (rest x = +30 -> +24 = abs +54 forward, -78 = abs -48 back)
      ik_foot_r: {
        translate: [
          { time: 0.0, x: 24, y: 2, easing: 'linear' }, // Front heel contact (+54)
          { time: 0.1, x: 10, y: 0, easing: 'linear' }, // Flat planted stance (+40)
          { time: 0.2, x: -24, y: 0, easing: 'linear' }, // Mid-stance under hip (+6)
          { time: 0.3, x: -56, y: 0, easing: 'quadOut' }, // Rear push stance (-26)
          { time: 0.4, x: -78, y: 12, easing: 'quadOut' }, // Toe-off push (-48, heel lifting!)
          { time: 0.5, x: -54, y: 34, easing: 'sineInOut' }, // Rear knee tuck & lift
          { time: 0.6, x: -20, y: 38, easing: 'sineInOut' }, // Passing high OVER back leg!
          { time: 0.7, x: 14, y: 22, easing: 'quadIn' }, // Reaching forward to strike
          { time: 0.8, x: 24, y: 2, easing: 'linear' },
        ],
        rotate: [
          { time: 0.0, value: 14, easing: 'quadOut' }, // Heel-strike toe up
          { time: 0.07, value: 0, easing: 'linear' }, // Flat on stone!
          { time: 0.3, value: 0, easing: 'quadIn' },
          { time: 0.4, value: -26, easing: 'sineInOut' }, // Toe-off heel lift (boot still faces forward-right!)
          { time: 0.6, value: -14, easing: 'sineInOut' }, // Relaxed foot trailing through swing
          { time: 0.72, value: 10, easing: 'quadIn' }, // Preparing for heel strike
          { time: 0.8, value: 14, easing: 'linear' },
        ],
      },
      // Background left leg IK (180° opposite phase! rest x = -30 -> +84 = abs +54, -18 = abs -48)
      ik_foot_l: {
        translate: [
          { time: 0.0, x: -18, y: 12, easing: 'quadOut' }, // Rear toe-off (-48)
          { time: 0.1, x: 6, y: 34, easing: 'sineInOut' }, // Rear knee tuck
          { time: 0.2, x: 40, y: 38, easing: 'sineInOut' }, // Passing behind front leg!
          { time: 0.3, x: 74, y: 22, easing: 'quadIn' }, // Reaching forward
          { time: 0.4, x: 84, y: 2, easing: 'linear' }, // Front heel contact (+54)
          { time: 0.5, x: 70, y: 0, easing: 'linear' }, // Flat planted stance (+40)
          { time: 0.6, x: 36, y: 0, easing: 'linear' }, // Mid-stance under hip (+6)
          { time: 0.7, x: 4, y: 0, easing: 'quadOut' }, // Rear push stance (-26)
          { time: 0.8, x: -18, y: 12, easing: 'linear' },
        ],
        rotate: [
          { time: 0.0, value: -26, easing: 'sineInOut' },
          { time: 0.2, value: -14, easing: 'sineInOut' },
          { time: 0.32, value: 10, easing: 'quadIn' },
          { time: 0.4, value: 14, easing: 'quadOut' },
          { time: 0.47, value: 0, easing: 'linear' },
          { time: 0.7, value: 0, easing: 'quadIn' },
          { time: 0.8, value: -26, easing: 'linear' },
        ],
      },
      // Counter-swinging heavy warrior arms (Pip held clear forward-right matching docs/concepts/poses/warrior/walk.jpg!)
      upper_arm_r: {
        rotate: [
          { time: 0.0, value: 14, easing: 'sineInOut' },
          { time: 0.4, value: 30, easing: 'sineInOut' },
          { time: 0.8, value: 14, easing: 'linear' },
        ],
      },
      forearm_r: {
        rotate: [
          { time: 0.0, value: 30, easing: 'sineInOut' },
          { time: 0.4, value: 44, easing: 'sineInOut' },
          { time: 0.8, value: 30, easing: 'linear' },
        ],
      },
      hand_r: {
        rotate: [
          { time: 0.0, value: -16, easing: 'sineInOut' },
          { time: 0.4, value: -8, easing: 'sineInOut' },
          { time: 0.8, value: -16, easing: 'linear' },
        ],
      },
      upper_arm_l: {
        rotate: [
          { time: 0.0, value: 40, easing: 'sineInOut' },
          { time: 0.4, value: 12, easing: 'sineInOut' },
          { time: 0.8, value: 40, easing: 'linear' },
        ],
      },
      forearm_l: {
        rotate: [
          { time: 0.0, value: 58, easing: 'sineInOut' },
          { time: 0.4, value: 36, easing: 'sineInOut' },
          { time: 0.8, value: 58, easing: 'linear' },
        ],
      },
    },
    events: [
      { time: 0.04, name: 'footstep_r', cueId: 'footstep_stone', volume: 0.45 },
      { time: 0.44, name: 'footstep_l', cueId: 'footstep_stone', volume: 0.45 },
    ],
  });

  // 3. ATTACK (0.76s): Brutal Darkest-Dungeon / Slay-the-Spire heavy greatsword cleave!
  // Anticipation coil back (0..0.18s) -> explosive stepped lunge + additive vfx_slash + 65ms hitstop (0.22..0.34s) -> heavy recovery (0.34..0.76s)
  const attack = ClipSchema.parse({
    schemaVersion: 1,
    id: 'attack',
    rigId: 'warrior_spine',
    duration: 0.76,
    loop: false,
    bones: {
      pelvis: {
        translate: [
          { time: 0.0, x: 0, y: -10, easing: 'quadOut' },
          { time: 0.16, x: -24, y: -20, easing: 'quadIn' }, // Deep coil back
          { time: 0.23, x: 34, y: -24, easing: 'stepped' }, // Explosive stepped lunge!
          { time: 0.34, x: 34, y: -24, easing: 'cubicOut' }, // Impact hold!
          { time: 0.76, x: 0, y: -10, easing: 'linear' },
        ],
        rotate: [
          { time: 0.0, value: 0, easing: 'quadOut' },
          { time: 0.16, value: 8, easing: 'quadIn' },
          { time: 0.23, value: -10, easing: 'stepped' },
          { time: 0.34, value: -10, easing: 'cubicOut' },
          { time: 0.76, value: 0, easing: 'linear' },
        ],
      },
      torso: {
        rotate: [
          { time: 0.0, value: 2, easing: 'quadOut' },
          { time: 0.16, value: 22, easing: 'quadIn' }, // Shoulders coiled back!
          { time: 0.23, value: -20, easing: 'stepped' }, // Driving body into cleave!
          { time: 0.34, value: -20, easing: 'cubicOut' },
          { time: 0.76, value: 2, easing: 'linear' },
        ],
      },
      head: {
        rotate: [
          { time: 0.0, value: -1, easing: 'quadOut' },
          { time: 0.16, value: -14, easing: 'quadIn' },
          { time: 0.23, value: 14, easing: 'stepped' },
          { time: 0.34, value: 14, easing: 'cubicOut' },
          { time: 0.76, value: -1, easing: 'linear' },
        ],
      },
      upper_arm_r: {
        rotate: [
          { time: 0.0, value: 24, easing: 'quadOut' },
          { time: 0.16, value: 120, easing: 'quadIn' }, // Raised high overhead windup!
          { time: 0.23, value: 52, easing: 'stepped' }, // Driving forward-right cleave matching attack.jpg!
          { time: 0.34, value: 44, easing: 'cubicOut' },
          { time: 0.76, value: 24, easing: 'linear' },
        ],
      },
      forearm_r: {
        rotate: [
          { time: 0.0, value: 38, easing: 'quadOut' },
          { time: 0.16, value: 44, easing: 'quadIn' },
          { time: 0.23, value: 22, easing: 'stepped' }, // Extended full power follow-through!
          { time: 0.34, value: 18, easing: 'cubicOut' },
          { time: 0.76, value: 38, easing: 'linear' },
        ],
      },
      hand_r: {
        rotate: [
          { time: 0.0, value: -20, easing: 'quadOut' },
          { time: 0.16, value: 30, easing: 'quadIn' }, // Pip cocked overhead!
          { time: 0.23, value: -34, easing: 'stepped' }, // Blade slashing boldly forward-right-up!
          { time: 0.34, value: -38, easing: 'cubicOut' },
          { time: 0.76, value: -20, easing: 'linear' },
        ],
      },
      upper_arm_l: {
        rotate: [
          { time: 0.0, value: 30, easing: 'quadOut' },
          { time: 0.16, value: 64, easing: 'quadIn' },
          { time: 0.23, value: -26, easing: 'stepped' }, // Offhand counter-whips back for power!
          { time: 0.34, value: -26, easing: 'cubicOut' },
          { time: 0.76, value: 30, easing: 'linear' },
        ],
      },
      forearm_l: {
        rotate: [
          { time: 0.0, value: 58, easing: 'quadOut' },
          { time: 0.16, value: 70, easing: 'quadIn' },
          { time: 0.23, value: 44, easing: 'stepped' },
          { time: 0.34, value: 44, easing: 'cubicOut' },
          { time: 0.76, value: 58, easing: 'linear' },
        ],
      },
      // Feet lunge forward cleanly on impact, stay glued on stone floor!
      ik_foot_r: {
        translate: [
          { time: 0.0, x: 18, y: 0, easing: 'quadOut' },
          { time: 0.16, x: 14, y: 0, easing: 'quadIn' },
          { time: 0.23, x: 56, y: 0, easing: 'stepped' },
          { time: 0.38, x: 56, y: 0, easing: 'cubicOut' },
          { time: 0.76, x: 18, y: 0, easing: 'linear' },
        ],
      },
      ik_foot_l: {
        translate: [
          { time: 0.0, x: -24, y: 0, easing: 'linear' },
          { time: 0.76, x: -24, y: 0, easing: 'linear' },
        ],
      },
      vfx_anchor: {
        translate: [
          { time: 0.22, x: 18, y: 24, easing: 'quadOut' },
          { time: 0.36, x: 56, y: 6, easing: 'linear' },
        ],
        scale: [
          { time: 0.22, x: 0.88, y: 0.88, easing: 'quadOut' },
          { time: 0.26, x: 1.2, y: 1.18, easing: 'quadIn' },
          { time: 0.37, x: 1.32, y: 0.9, easing: 'linear' },
        ],
      },
    },
    slots: {
      vfx_slash: [
        { time: 0.0, attachment: null },
        { time: 0.22, attachment: 'slash' },
        { time: 0.37, attachment: null },
      ],
    },
    events: [
      { time: 0.2, name: 'swing', cueId: 'orc_cleave_telegraph', volume: 0.85 },
      { time: 0.23, name: 'hit', cueId: 'damage_tick', volume: 1.0, hitstop: 0.065 },
    ],
  });

  // 4. HURT (0.56s): Sharp knockback recoil matching docs/concepts/poses/warrior/hurt.jpg (feet braced, cloak whips back!)
  const hurt = ClipSchema.parse({
    schemaVersion: 1,
    id: 'hurt',
    rigId: 'warrior_spine',
    duration: 0.56,
    loop: false,
    bones: {
      pelvis: {
        translate: [
          { time: 0.0, x: 0, y: -10, easing: 'stepped' },
          { time: 0.04, x: -24, y: -22, easing: 'quadOut' },
          { time: 0.16, x: -28, y: -24, easing: 'cubicOut' },
          { time: 0.56, x: 0, y: -10, easing: 'linear' },
        ],
        rotate: [
          { time: 0.0, value: 0, easing: 'stepped' },
          { time: 0.04, value: 14, easing: 'quadOut' },
          { time: 0.16, value: 16, easing: 'cubicOut' },
          { time: 0.56, value: 0, easing: 'linear' },
        ],
      },
      torso: {
        rotate: [
          { time: 0.0, value: 2, easing: 'stepped' },
          { time: 0.04, value: 24, easing: 'quadOut' },
          { time: 0.16, value: 26, easing: 'cubicOut' },
          { time: 0.56, value: 2, easing: 'linear' },
        ],
      },
      head: {
        rotate: [
          { time: 0.0, value: -1, easing: 'stepped' },
          { time: 0.04, value: 26, easing: 'quadOut' },
          { time: 0.18, value: 20, easing: 'cubicOut' },
          { time: 0.56, value: -1, easing: 'linear' },
        ],
      },
      upper_arm_r: {
        rotate: [
          { time: 0.0, value: 24, easing: 'stepped' },
          { time: 0.04, value: -6, easing: 'quadOut' },
          { time: 0.18, value: -2, easing: 'cubicOut' },
          { time: 0.56, value: 24, easing: 'linear' },
        ],
      },
      forearm_r: {
        rotate: [
          { time: 0.0, value: 38, easing: 'stepped' },
          { time: 0.04, value: 34, easing: 'quadOut' },
          { time: 0.56, value: 38, easing: 'linear' },
        ],
      },
      upper_arm_l: {
        rotate: [
          { time: 0.0, value: 30, easing: 'stepped' },
          { time: 0.04, value: 68, easing: 'quadOut' }, // Raising left forearm to brace against blast!
          { time: 0.56, value: 30, easing: 'linear' },
        ],
      },
      forearm_l: {
        rotate: [
          { time: 0.0, value: 58, easing: 'stepped' },
          { time: 0.04, value: 86, easing: 'quadOut' },
          { time: 0.56, value: 58, easing: 'linear' },
        ],
      },
      ik_foot_r: {
        translate: [
          { time: 0.0, x: 18, y: 0, easing: 'linear' },
          { time: 0.56, x: 18, y: 0, easing: 'linear' },
        ],
      },
      ik_foot_l: {
        translate: [
          { time: 0.0, x: -24, y: 0, easing: 'linear' },
          { time: 0.56, x: -24, y: 0, easing: 'linear' },
        ],
      },
    },
    proceduralLayers: [
      { kind: 'shake', bone: 'torso', frequencyHz: 24, amplitudeX: 5, amplitudeY: 3, amplitudeRotation: 4, decay: 6.5, seed: 7 },
    ],
    events: [{ time: 0.03, name: 'hurt_impact', cueId: 'damage_tick', volume: 0.9, hitstop: 0.045 }],
  });

  // 5. PICKUP (1.05s): Deep IK kneel -> open right hand reaches Pip lying on the wet flagstones -> seamless <1px grab handoff -> heroic rise!
  // Compute exact world hand_r sword_r position at grab frame (t = 0.48s) so Pip's world->socket transition has <0.5px error!
  const pickupDraft = ClipSchema.parse({
    schemaVersion: 1,
    id: 'pickup',
    rigId: 'warrior_spine',
    duration: 1.05,
    loop: false,
    bones: {
      pelvis: {
        translate: [
          { time: 0.0, x: 0, y: -10, easing: 'quadInOut' },
          { time: 0.42, x: 16, y: -88, easing: 'quadOut' }, // Deep athletic kneel!
          { time: 0.54, x: 16, y: -88, easing: 'cubicInOut' }, // Grasp pause!
          { time: 1.05, x: 0, y: -10, easing: 'linear' },
        ],
        rotate: [
          { time: 0.0, value: 0, easing: 'quadInOut' },
          { time: 0.42, value: -10, easing: 'quadOut' },
          { time: 0.54, value: -10, easing: 'cubicInOut' },
          { time: 1.05, value: 0, easing: 'linear' },
        ],
      },
      torso: {
        rotate: [
          { time: 0.0, value: 2, easing: 'quadInOut' },
          { time: 0.42, value: -26, easing: 'quadOut' }, // Leaning forward toward Pip on flagstones!
          { time: 0.54, value: -26, easing: 'cubicInOut' },
          { time: 1.05, value: 2, easing: 'linear' },
        ],
      },
      head: {
        rotate: [
          { time: 0.0, value: -1, easing: 'quadInOut' },
          { time: 0.42, value: -16, easing: 'quadOut' }, // Eyes locked down on Pip's crossguard eye!
          { time: 0.54, value: -12, easing: 'cubicInOut' },
          { time: 1.05, value: -1, easing: 'linear' },
        ],
      },
      upper_arm_r: {
        rotate: [
          { time: 0.0, value: 14, easing: 'quadInOut' },
          { time: 0.42, value: 38, easing: 'quadOut' },
          { time: 0.54, value: 38, easing: 'cubicInOut' },
          { time: 1.05, value: 22, easing: 'linear' },
        ],
      },
      forearm_r: {
        rotate: [
          { time: 0.0, value: 24, easing: 'quadInOut' },
          { time: 0.42, value: 10, easing: 'quadOut' }, // Reaching right down onto Pip's hilt!
          { time: 0.54, value: 10, easing: 'cubicInOut' },
          { time: 1.05, value: 36, easing: 'linear' },
        ],
      },
      hand_r: {
        rotate: [
          { time: 0.0, value: -10, easing: 'quadInOut' },
          { time: 0.42, value: -42, easing: 'quadOut' },
          { time: 0.54, value: -42, easing: 'cubicInOut' },
          { time: 1.05, value: -14, easing: 'linear' },
        ],
      },
      upper_arm_l: {
        rotate: [
          { time: 0.0, value: 24, easing: 'quadInOut' },
          { time: 0.42, value: -12, easing: 'quadOut' },
          { time: 0.54, value: -12, easing: 'cubicInOut' },
          { time: 1.05, value: 30, easing: 'linear' },
        ],
      },
      forearm_l: {
        rotate: [
          { time: 0.0, value: 46, easing: 'quadInOut' },
          { time: 0.42, value: 26, easing: 'quadOut' },
          { time: 0.54, value: 26, easing: 'cubicInOut' },
          { time: 1.05, value: 58, easing: 'linear' },
        ],
      },
      ik_foot_r: {
        translate: [
          { time: 0.0, x: 18, y: 0, easing: 'linear' },
          { time: 1.05, x: 18, y: 0, easing: 'linear' },
        ],
      },
      ik_foot_l: {
        translate: [
          { time: 0.0, x: -24, y: 0, easing: 'linear' },
          { time: 1.05, x: -24, y: 0, easing: 'linear' },
        ],
      },
    },
    events: [{ time: 0.48, name: 'grab', cueId: 'parry_clang', volume: 0.8 }],
  });

  // Sample exact sword_r socket world transform at grab time (0.48s) so world -> socket handoff has 0.00px pop!
  const compiledPickupDraft = compileClip(pickupDraft, rigDef, rig);
  const { RigPlayer } = awaitOrSyncPlayer();
  const probe = new RigPlayer(rig, [compiledPickupDraft]);
  probe.play('pickup', 0);
  probe.seek(0.48);
  const grabSock = { x: 0, y: 0, rotationDeg: 0, worldOverride: false };
  probe.getSocketWorldTransform('sword_r', grabSock);
  const pickup = ClipSchema.parse({
    ...pickupDraft,
    socketOverrides: {
      sword_r: [
        { time: 0.0, mode: 'world', x: Math.round(grabSock.x * 100) / 100, y: Math.round(grabSock.y * 100) / 100, rotation: Math.round(grabSock.rotationDeg * 100) / 100, easing: 'stepped' },
        { time: 0.48, mode: 'socket', x: 0, y: 0, rotation: 0, easing: 'linear' },
      ],
    },
  });

  // 6. DIE (1.15s): Host drops to knees -> collapses backward onto crimson cloak -> Pip drops onto stone floor and stays visible ("The host fell. Pip remains.")
  const dieDraft = ClipSchema.parse({
    schemaVersion: 1,
    id: 'die',
    rigId: 'warrior_spine',
    duration: 1.15,
    loop: false,
    bones: {
      pelvis: {
        translate: [
          { time: 0.0, x: 0, y: -10, easing: 'quadIn' },
          { time: 0.34, x: -18, y: -96, easing: 'quadIn' }, // Crumple to knees
          { time: 0.72, x: -42, y: -158, easing: 'bounceOut' }, // Collapse onto stone floor (head & shoulders rest cleanly ABOVE y = 0!)
          { time: 1.15, x: -42, y: -158, easing: 'linear' },
        ],
        rotate: [
          { time: 0.0, value: 0, easing: 'quadIn' },
          { time: 0.34, value: 24, easing: 'quadIn' },
          { time: 0.72, value: 76, easing: 'bounceOut' }, // Fallen reclined on back/cloak
          { time: 1.15, value: 76, easing: 'linear' },
        ],
      },
      torso: {
        rotate: [
          { time: 0.0, value: 2, easing: 'quadIn' },
          { time: 0.34, value: -14, easing: 'quadIn' },
          { time: 0.72, value: 6, easing: 'bounceOut' },
          { time: 1.15, value: 6, easing: 'linear' },
        ],
      },
      head: {
        rotate: [
          { time: 0.0, value: -1, easing: 'quadIn' },
          { time: 0.34, value: -24, easing: 'quadIn' },
          { time: 0.76, value: 18, easing: 'bounceOut' },
          { time: 1.15, value: 18, easing: 'linear' },
        ],
      },
      upper_arm_r: {
        rotate: [
          { time: 0.0, value: 22, easing: 'quadIn' },
          { time: 0.34, value: 10, easing: 'quadOut' },
          { time: 0.76, value: 18, easing: 'bounceOut' },
          { time: 1.15, value: 18, easing: 'linear' },
        ],
      },
      forearm_r: {
        rotate: [
          { time: 0.0, value: 36, easing: 'quadIn' },
          { time: 0.76, value: 24, easing: 'bounceOut' },
          { time: 1.15, value: 24, easing: 'linear' },
        ],
      },
      upper_arm_l: {
        rotate: [
          { time: 0.0, value: 30, easing: 'quadIn' },
          { time: 0.76, value: 14, easing: 'bounceOut' },
          { time: 1.15, value: 14, easing: 'linear' },
        ],
      },
      ik_foot_r: {
        translate: [
          { time: 0.0, x: 18, y: 0, easing: 'quadIn' },
          { time: 0.34, x: 24, y: 0, easing: 'quadOut' },
          { time: 0.72, x: 92, y: 8, easing: 'bounceOut' },
          { time: 1.15, x: 92, y: 8, easing: 'linear' },
        ],
        rotate: [
          { time: 0.0, value: 0, easing: 'quadIn' },
          { time: 0.72, value: -68, easing: 'bounceOut' },
          { time: 1.15, value: -68, easing: 'linear' },
        ],
      },
      ik_foot_l: {
        translate: [
          { time: 0.0, x: -24, y: 0, easing: 'quadIn' },
          { time: 0.34, x: -20, y: 0, easing: 'quadOut' },
          { time: 0.72, x: 46, y: 6, easing: 'bounceOut' },
          { time: 1.15, x: 46, y: 6, easing: 'linear' },
        ],
        rotate: [
          { time: 0.0, value: 0, easing: 'quadIn' },
          { time: 0.72, value: -62, easing: 'bounceOut' },
          { time: 1.15, value: -62, easing: 'linear' },
        ],
      },
    },
    events: [
      { time: 0.34, name: 'drop', cueId: 'sword_floor_clang', volume: 0.75 },
      { time: 0.72, name: 'collapse', cueId: 'death_notch_burn', volume: 0.9 },
    ],
  });

  const compiledDieDraft = compileClip(dieDraft, rigDef, rig);
  probe.addClip(compiledDieDraft);
  probe.play('die', 0);
  probe.seek(0.34);
  const dropSock = { x: 0, y: 0, rotationDeg: 0, worldOverride: false };
  probe.getSocketWorldTransform('sword_r', dropSock);
  const die = ClipSchema.parse({
    ...dieDraft,
    socketOverrides: {
      sword_r: [
        { time: 0.0, mode: 'socket', x: 0, y: 0, rotation: 0, easing: 'stepped' },
        { time: 0.34, mode: 'world', x: Math.round(dropSock.x * 100) / 100, y: Math.round(dropSock.y * 100) / 100, rotation: Math.round(dropSock.rotationDeg * 100) / 100, easing: 'quadIn' },
        { time: 0.62, mode: 'world', x: Math.round((dropSock.x + 22) * 100) / 100, y: 36, rotation: -84, easing: 'bounceOut' },
        { time: 1.15, mode: 'world', x: Math.round((dropSock.x + 22) * 100) / 100, y: 36, rotation: -84, easing: 'linear' },
      ],
    },
  });

  return { idle, walk, attack, hurt, pickup, die };
}

import { RigPlayer as DirectRigPlayer } from '../../src/anim/player.ts';
function awaitOrSyncPlayer() {
  return { RigPlayer: DirectRigPlayer };
}

function main(): void {
  const here = dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolve(here, '../..');
  const atlasPath = join(repoRoot, 'public/assets/art/warrior_spine/warrior_spine_atlas.json');
  const atlas = JSON.parse(readFileSync(atlasPath, 'utf8')) as SpriteAtlas;

  const rigDef = buildWarriorSpineRig(atlas);
  const rigReport = validateRig(rigDef, { atlas });
  if (!rigReport.valid) {
    console.error('Rig validation failed:', rigReport.issues);
    process.exit(1);
  }
  const rigOutPath = join(repoRoot, 'content/rigs/warrior_spine.rig.json');
  mkdirSync(dirname(rigOutPath), { recursive: true });
  writeFileSync(rigOutPath, JSON.stringify(rigDef, null, 2) + '\n', 'utf8');

  const clips = buildWarriorSpineClips(rigDef);
  const clipsDir = join(repoRoot, 'content/anims/warrior_spine');
  mkdirSync(clipsDir, { recursive: true });

  for (const [name, clip] of Object.entries(clips)) {
    const clipReport = validateClip(clip, rigDef);
    if (!clipReport.valid) {
      console.error(`Clip "${name}" validation failed:`, clipReport.issues);
      process.exit(1);
    }
    writeFileSync(join(clipsDir, `${name}.anim.json`), JSON.stringify(clip, null, 2) + '\n', 'utf8');
  }
  console.log(`Authored warrior_spine.rig.json (${rigDef.bones.length} bones, ${rigDef.constraints.length} constraints) + ${Object.keys(clips).length} clips!`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
