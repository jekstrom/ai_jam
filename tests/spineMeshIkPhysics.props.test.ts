import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { ClipSchema } from '../src/anim/clipSchema.ts';
import { RigPlayer } from '../src/anim/player.ts';
import { RigSchema, type RigDefinition } from '../src/anim/rigSchema.ts';
import {
  FLOATS_PER_WORLD_BONE,
  compileClip,
  compileRig,
  evaluateMeshVertices,
} from '../src/anim/solver.ts';
import { validateClip, validateRig } from '../src/anim/validate.ts';
import { check } from './support/params.ts';

function makeLegAndCapeTestRig(bendDirection: 1 | -1 = 1): RigDefinition {
  // Right-facing character leg: hip at (0, 140), knee at (0, 70), ankle at (0, 0).
  // Plus 2-segment physics cape hanging from torso at (-10, 180) -> (-20, 120) -> (-30, 60).
  return RigSchema.parse({
    schemaVersion: 1,
    id: 'test_spine_rig',
    pixelsPerUnit: 1,
    bones: [
      { name: 'root', parent: null, x: 0, y: 0, rotation: 0 },
      { name: 'pelvis', parent: 'root', x: 0, y: 140, rotation: 0 },
      { name: 'torso', parent: 'pelvis', x: 0, y: 40, rotation: 0 },
      { name: 'thigh', parent: 'pelvis', x: 0, y: 0, rotation: 0, length: 70 },
      { name: 'shin', parent: 'thigh', x: 0, y: -70, rotation: 0, length: 70 },
      { name: 'foot', parent: 'shin', x: 0, y: -70, rotation: 0, length: 24 },
      { name: 'ik_foot', parent: 'root', x: 0, y: 0, rotation: 0 },
      { name: 'cape_0', parent: 'torso', x: -10, y: 0, rotation: -100, length: 60 },
      { name: 'cape_1', parent: 'cape_0', x: 60, y: 0, rotation: 0, length: 60 },
    ],
    constraints: [
      {
        kind: 'ik',
        upper: 'thigh',
        lower: 'shin',
        effector: 'foot',
        target: 'ik_foot',
        mix: 1,
        bendDirection,
        matchTargetRotation: true,
      },
      {
        kind: 'physics',
        bone: 'cape_0',
        inertia: 1.2,
        strength: 24,
        damping: 4.5,
        gravity: 16,
        wind: 6,
        windFrequencyHz: 1.0,
        windPhase: 0,
        limitDeg: 40,
        mix: 1,
      },
      {
        kind: 'physics',
        bone: 'cape_1',
        inertia: 1.5,
        strength: 18,
        damping: 3.8,
        gravity: 16,
        wind: 9,
        windFrequencyHz: 1.0,
        windPhase: 0.9,
        limitDeg: 50,
        mix: 1,
      },
    ],
    slots: [
      { name: 'cape', bone: 'cape_0', attachment: 'default', blendMode: 'normal' },
      { name: 'leg', bone: 'thigh', attachment: 'default', blendMode: 'normal' },
      { name: 'vfx_slash', bone: 'torso', attachment: null, blendMode: 'additive' },
    ],
    attachments: {
      cape: {
        default: { part: 'test/cape', x: 0, y: 0, rotation: 0 },
      },
      leg: {
        default: {
          part: 'test/leg',
          x: 0,
          y: 0,
          rotation: 0,
          // 6 vertices: top hip (100% thigh), knee ring (50/50 thigh/shin), bottom ankle (100% shin)
          mesh: {
            vertices: [-15, 0, 15, 0, -15, -70, 15, -70, -15, -140, 15, -140],
            uvs: [0, 0, 1, 0, 0, 0.5, 1, 0.5, 0, 1, 1, 1],
            triangles: [0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4],
            weights: [
              [{ bone: 'thigh', weight: 1 }],
              [{ bone: 'thigh', weight: 1 }],
              [
                { bone: 'thigh', weight: 0.5 },
                { bone: 'shin', weight: 0.5 },
              ],
              [
                { bone: 'thigh', weight: 0.5 },
                { bone: 'shin', weight: 0.5 },
              ],
              [{ bone: 'shin', weight: 1 }],
              [{ bone: 'shin', weight: 1 }],
            ],
          },
        },
      },
      vfx_slash: {
        slash: { part: 'test/slash', x: 40, y: 10, rotation: 0 },
      },
    },
    skins: {},
    sockets: {},
  });
}

describe('Spine 2D engine extensions (LBS meshes, 2-bone IK, physics, slot swaps, additive VFX, hitstop)', () => {
  it('converges 2-bone IK accurately onto reachable targets and obeys knee bendDirection strictly', async () => {
    const rigDef = makeLegAndCapeTestRig(1);
    expect(validateRig(rigDef).valid).toBe(true);
    const rig = compileRig(rigDef);
    expect(rig.ikCount).toBe(1);
    expect(rig.physicsCount).toBe(2);
    expect(rig.hasMeshes).toBe(true);
    expect(rig.hasAdditiveSlots).toBe(true);

    const shinIdx = rig.boneNameToIndex.get('shin')!;
    const footIdx = rig.boneNameToIndex.get('foot')!;

    await check(
      'spine.ik-leg-convergence',
      fc.property(
        fc.double({ min: -55, max: 65, noNaN: true }),
        fc.double({ min: 15, max: 75, noNaN: true }),
        fc.double({ min: -25, max: 25, noNaN: true }),
        (tx, ty, trot) => {
          fc.pre(Math.hypot(tx, ty - 140) <= 135);
          const clipDef = ClipSchema.parse({
            schemaVersion: 1,
            id: 'ik_probe',
            rigId: rigDef.id,
            duration: 0.5,
            loop: false,
            bones: {
              ik_foot: {
                translate: [{ time: 0, x: tx, y: ty, easing: 'linear' }],
                rotate: [{ time: 0, value: trot, easing: 'linear' }],
              },
            },
          });
          const player = new RigPlayer(rig, [compileClip(clipDef, rigDef, rig)]);
          player.play('ik_probe', 0);
          player.seek(0);

          const W = player.pose.worldTransforms;
          const fx = W[footIdx * FLOATS_PER_WORLD_BONE + 4];
          const fy = W[footIdx * FLOATS_PER_WORLD_BONE + 5];
          // Target is well inside reach (max reach = 140), so effector locks within < 0.05px!
          expect(Math.hypot(fx - tx, fy - ty)).toBeLessThan(0.05);

          // Knee (shin origin) must sit strictly forward (+x side of hip->foot chord) for bendDirection = +1!
          const kx = W[shinIdx * FLOATS_PER_WORLD_BONE + 4];
          const ky = W[shinIdx * FLOATS_PER_WORLD_BONE + 5];
          // Cross product (foot - hip) x (knee - hip): for hip=(0,140), foot=(tx,ty), forward knee has cross > 0!
          const cross = (tx - 0) * (ky - 140) - (ty - 140) * (kx - 0);
          expect(cross).toBeGreaterThan(0);

          // Effector matches target world rotation when matchTargetRotation = true.
          const footRotDeg = (player.pose.worldRotRad[footIdx] * 180) / Math.PI;
          expect(Math.abs(footRotDeg - trot)).toBeLessThan(0.05);
        },
      ),
    );
  });

  it('evaluates LBS weighted mesh vertices with pixel-exact bind pose and continuous knee bending', () => {
    const rigDef = makeLegAndCapeTestRig(1);
    const rig = compileRig(rigDef);
    const legAttIdx = rig.defaultSlotAttachment[rig.slotNameToIndex.get('leg')!];
    const mesh = rig.attachments[legAttIdx].mesh!;
    const out = new Float32Array(mesh.vertexCount * 2);

    // 1. At rest pose (ik_foot at (0, 0)), skinned vertices must match bind pose exact coords.
    const restClip = ClipSchema.parse({
      schemaVersion: 1,
      id: 'rest',
      rigId: rigDef.id,
      duration: 0.5,
      loop: false,
      bones: {},
    });
    const player = new RigPlayer(rig, [compileClip(restClip, rigDef, rig)]);
    player.play('rest', 0);
    player.seek(0);
    evaluateMeshVertices(mesh, player.pose, out);
    // Hip vertex 0: (-15, 140), Ankle vertex 4: (-15, 0)
    expect(Math.hypot(out[0] - -15, out[1] - 140)).toBeLessThan(0.1);
    expect(Math.hypot(out[8] - -15, out[9] - 0)).toBeLessThan(0.1);

    // 2. Lift foot by 45px -> knee bends forward, bottom vertices stay rigidly locked to shin at y~45!
    const liftClip = ClipSchema.parse({
      schemaVersion: 1,
      id: 'lift',
      rigId: rigDef.id,
      duration: 0.5,
      loop: false,
      bones: {
        ik_foot: { translate: [{ time: 0, x: 10, y: 45, easing: 'linear' }] },
      },
    });
    player.addClip(compileClip(liftClip, rigDef, rig));
    player.play('lift', 0);
    player.seek(0);
    evaluateMeshVertices(mesh, player.pose, out);
    // Midpoint of ankle vertices (4 & 5) tracks foot at (10, 45)
    const ankleMidX = (out[8] + out[10]) * 0.5;
    const ankleMidY = (out[9] + out[11]) * 0.5;
    expect(Math.hypot(ankleMidX - 10, ankleMidY - 45)).toBeLessThan(0.2);
    // Ankle width stays preserved (30px rigid shin/boot width)
    expect(Math.hypot(out[10] - out[8], out[11] - out[9])).toBeCloseTo(30, 1);
    // Every vertex is finite
    for (let i = 0; i < out.length; i++) expect(Number.isFinite(out[i])).toBe(true);
  });

  it('integrates deterministic spring-damper physics and reproduces identical state on seek()', () => {
    const rigDef = makeLegAndCapeTestRig(1);
    const rig = compileRig(rigDef);
    const lunge = ClipSchema.parse({
      schemaVersion: 1,
      id: 'lunge',
      rigId: rigDef.id,
      duration: 0.6,
      loop: false,
      bones: {
        pelvis: {
          translate: [
            { time: 0, x: 0, y: 0, easing: 'quadOut' },
            { time: 0.2, x: 60, y: 0, easing: 'quadInOut' },
            { time: 0.6, x: 0, y: 0, easing: 'linear' },
          ],
        },
      },
    });
    const player = new RigPlayer(rig, [compileClip(lunge, rigDef, rig)]);
    player.play('lunge', 0);
    player.seek(0.22);
    const cape0A = player.pose.physAngleOffset[0];
    const cape1A = player.pose.physAngleOffset[1];
    // Lunge motion + wind must deflect the physics cape noticeably (non-zero, within clamp limits).
    expect(Math.abs(cape0A) + Math.abs(cape1A)).toBeGreaterThan(0.01);
    expect(Math.abs(cape0A)).toBeLessThanOrEqual((40 * Math.PI) / 180 + 1e-4);

    // Seeking elsewhere and back to 0.22 must produce bit-identical results.
    player.seek(0.5);
    player.seek(0.22);
    expect(player.pose.physAngleOffset[0]).toBe(cape0A);
    expect(player.pose.physAngleOffset[1]).toBe(cape1A);
  });

  it('toggles additive VFX slots via clip slot tracks without leaking into other clips, and freezes on hitstop', () => {
    const rigDef = makeLegAndCapeTestRig(1);
    const rig = compileRig(rigDef);
    const vfxSlot = rig.slotNameToIndex.get('vfx_slash')!;
    const slashAtt = rig.slotAttachmentMaps[vfxSlot].get('slash')!;

    const attackClip = ClipSchema.parse({
      schemaVersion: 1,
      id: 'attack',
      rigId: rigDef.id,
      duration: 0.5,
      loop: false,
      slots: {
        vfx_slash: [
          { time: 0, attachment: null },
          { time: 0.15, attachment: 'slash' },
          { time: 0.30, attachment: null },
        ],
      },
      events: [{ time: 0.16, name: 'impact', hitstop: 0.06 }],
    });
    const idleClip = ClipSchema.parse({
      schemaVersion: 1,
      id: 'idle',
      rigId: rigDef.id,
      duration: 1.0,
      loop: true,
    });
    expect(validateClip(attackClip, rigDef).valid).toBe(true);

    const player = new RigPlayer(rig, [
      compileClip(attackClip, rigDef, rig),
      compileClip(idleClip, rigDef, rig),
    ]);
    player.play('attack', 0);
    expect(player.pose.slotAttachments[vfxSlot]).toBe(-1);

    // Advance past impact at 0.16s -> slash visible AND hitstop triggered!
    player.update(0.17);
    expect(player.pose.slotAttachments[vfxSlot]).toBe(slashAtt);
    expect(player.isInHitstop).toBe(true);
    const frozenTime = player.time;

    // During hitstop (0.04s < 0.06s), clip time remains completely frozen!
    player.update(0.04);
    expect(player.time).toBe(frozenTime);
    expect(player.isInHitstop).toBe(true);

    // Finish hitstop (0.03s -> clears remaining 0.02s), next update resumes clip progression!
    player.update(0.03);
    expect(player.isInHitstop).toBe(false);
    player.update(0.16);
    expect(player.time).toBeGreaterThan(0.30);
    expect(player.pose.slotAttachments[vfxSlot]).toBe(-1);

    // Switching back to idle never leaks slash attachment.
    player.play('attack', 0);
    player.seek(0.20);
    expect(player.pose.slotAttachments[vfxSlot]).toBe(slashAtt);
    player.play('idle', 0);
    expect(player.pose.slotAttachments[vfxSlot]).toBe(-1);
  });
});
