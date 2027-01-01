import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { ClipSchema, type ClipDefinition } from '../src/anim/clipSchema.ts';
import { RigPlayer } from '../src/anim/player.ts';
import { RigSchema, type RigDefinition } from '../src/anim/rigSchema.ts';
import {
  blendLocalPoses,
  collectCrossedEvents,
  compileClip,
  compileRig,
  createPoseState,
  normalizeClipTime,
  sampleClipInto,
  solveWorldTransforms,
} from '../src/anim/solver.ts';
import { check } from './support/params.ts';

const repoRoot = resolve(import.meta.dirname, '..');

function makeTestRig(inheritRot = 1, constraintMix = 0.6): RigDefinition {
  return RigSchema.parse({
    schemaVersion: 1,
    id: 'prop_rig',
    pixelsPerUnit: 1,
    bones: [
      { name: 'pelvis', parent: null, x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, length: 40, inheritRotation: 1 },
      { name: 'torso', parent: 'pelvis', x: 0, y: 20, rotation: 0, scaleX: 1, scaleY: 1, length: 100, inheritRotation: 1 },
      { name: 'upper_arm_r', parent: 'torso', x: -30, y: 80, rotation: 0, scaleX: 1, scaleY: 1, length: 80, inheritRotation: inheritRot },
      { name: 'pauldron_r', parent: 'torso', x: -30, y: 80, rotation: 0, scaleX: 1, scaleY: 1, length: 40, inheritRotation: 1 },
      { name: 'hand_r', parent: 'upper_arm_r', x: 0, y: -80, rotation: 0, scaleX: 1, scaleY: 1, length: 30, inheritRotation: 1 },
    ],
    constraints: [
      { kind: 'copyRotation', bone: 'pauldron_r', target: 'upper_arm_r', mix: constraintMix, offset: 0 },
    ],
    slots: [
      { name: 'pelvis', bone: 'pelvis', attachment: 'default' },
      { name: 'torso', bone: 'torso', attachment: 'default' },
      { name: 'pauldron_r', bone: 'pauldron_r', attachment: 'default' },
      { name: 'oath', bone: 'hand_r', attachment: 'default' },
      { name: 'hand_r', bone: 'hand_r', attachment: 'default' },
    ],
    attachments: {
      pelvis: { default: { part: 'prop/pelvis', x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } },
      torso: { default: { part: 'prop/torso', x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } },
      pauldron_r: { default: { part: 'prop/pauldron_r', x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } },
      oath: { default: { part: 'prop/oath', x: 4, y: -20, rotation: 16, scaleX: 1, scaleY: 1 } },
      hand_r: { default: { part: 'prop/hand_r', x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } },
    },
    skins: {
      bare: { pauldron_r: null },
    },
    sockets: {
      sword_r: { bone: 'hand_r', x: 4, y: -20, rotation: 16, locked: true, part: 'prop/oath' },
    },
  });
}

describe('skeletal solver properties', () => {
  it('produces bit-identical world and socket transforms for identical inputs', async () => {
    await check(
      'anim.solver-determinism',
      fc.property(
        fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -120, max: 120, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -5, max: 10, noNaN: true, noDefaultInfinity: true }),
        (inh, mix, peakAngle, sampleTime) => {
          const rigDef = makeTestRig(inh, mix);
          const rig = compileRig(rigDef);
          const clipDef = ClipSchema.parse({
            schemaVersion: 1,
            id: 'swing',
            rigId: rigDef.id,
            duration: 1.0,
            loop: true,
            bones: {
              torso: {
                rotate: [
                  { time: 0, value: -10, easing: 'sineInOut' },
                  { time: 0.5, value: 15, easing: 'cubicOut' },
                  { time: 1.0, value: -10, easing: 'linear' },
                ],
              },
              upper_arm_r: {
                rotate: [
                  { time: 0, value: 0, easing: 'quadInOut' },
                  { time: 0.5, value: peakAngle, easing: 'sineInOut' },
                  { time: 1.0, value: 0, easing: 'linear' },
                ],
              },
            },
            proceduralLayers: [
              { kind: 'shake', bone: 'torso', frequencyHz: 18, amplitudeX: 4, amplitudeY: 3, amplitudeRotation: 2, decay: 3, seed: 9 },
            ],
          });
          const clip = compileClip(clipDef, rigDef, rig);

          const p1 = createPoseState(rig);
          const p2 = createPoseState(rig);

          sampleClipInto(rig, clip, sampleTime, p1.localX, p1.localY, p1.localRotRad, p1.localScaleX, p1.localScaleY);
          solveWorldTransforms(rig, p1, clip, sampleTime);

          sampleClipInto(rig, clip, sampleTime, p2.localX, p2.localY, p2.localRotRad, p2.localScaleX, p2.localScaleY);
          solveWorldTransforms(rig, p2, clip, sampleTime);

          // Bit-identical Float32Array outputs.
          expect(Array.from(p1.worldTransforms)).toEqual(Array.from(p2.worldTransforms));
          expect(Array.from(p1.socketWorld)).toEqual(Array.from(p2.socketWorld));
          for (const v of p1.worldTransforms) expect(Number.isFinite(v)).toBe(true);
        },
      ),
    );
  });

  it('respects inheritRotation and copyRotation constraint mix exactly', async () => {
    await check(
      'anim.constraints-and-inherit-rotation',
      fc.property(
        fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -90, max: 90, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -90, max: 90, noNaN: true, noDefaultInfinity: true }),
        (inh, mix, torsoDeg, armDeg) => {
          const rigDef = makeTestRig(inh, mix);
          const rig = compileRig(rigDef);
          const pose = createPoseState(rig);
          const torsoIdx = rig.boneNameToIndex.get('torso')!;
          const armIdx = rig.boneNameToIndex.get('upper_arm_r')!;
          const pauldronIdx = rig.boneNameToIndex.get('pauldron_r')!;

          for (let b = 0; b < rig.boneCount; b++) {
            pose.localX[b] = rig.restX[b];
            pose.localY[b] = rig.restY[b];
            pose.localRotRad[b] = rig.restRotRad[b];
            pose.localScaleX[b] = rig.restScaleX[b];
            pose.localScaleY[b] = rig.restScaleY[b];
          }
          const torsoRad = (torsoDeg * Math.PI) / 180;
          const armRad = (armDeg * Math.PI) / 180;
          pose.localRotRad[torsoIdx] = torsoRad;
          pose.localRotRad[armIdx] = armRad;

          solveWorldTransforms(rig, pose);

          // upper_arm_r world rotation = torsoRad * inheritRotation + armRad
          expect(pose.worldRotRad[armIdx]).toBeCloseTo(torsoRad * inh + armRad, 4);
          // pauldron_r world rotation = torsoRad + armRad * mix
          expect(pose.worldRotRad[pauldronIdx]).toBeCloseTo(torsoRad + armRad * mix, 4);
        },
      ),
    );
  });

  it('keeps sampled values within keyed bounds under monotone easings and clamps/wraps out-of-range times', async () => {
    const monotoneEasings = ['linear', 'quadIn', 'quadOut', 'quadInOut', 'cubicIn', 'cubicOut', 'cubicInOut', 'sineIn', 'sineOut', 'sineInOut', 'stepped'] as const;
    await check(
      'anim.clip-bounds',
      fc.property(
        fc.double({ min: -180, max: 180, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -180, max: 180, noNaN: true, noDefaultInfinity: true }),
        fc.constantFrom(...monotoneEasings),
        fc.boolean(),
        fc.double({ min: -5, max: 10, noNaN: true, noDefaultInfinity: true }),
        (v0, v1, easing, loop, queryTime) => {
          const rigDef = makeTestRig();
          const rig = compileRig(rigDef);
          const clipDef = ClipSchema.parse({
            schemaVersion: 1,
            id: 'bound_test',
            rigId: rigDef.id,
            duration: 1.5,
            loop,
            bones: {
              torso: {
                rotate: [
                  { time: 0, value: v0, easing },
                  { time: 1.5, value: v1, easing: 'linear' },
                ],
              },
            },
          });
          const clip = compileClip(clipDef, rigDef, rig);
          const pose = createPoseState(rig);
          sampleClipInto(rig, clip, queryTime, pose.localX, pose.localY, pose.localRotRad, pose.localScaleX, pose.localScaleY);

          const torsoIdx = rig.boneNameToIndex.get('torso')!;
          const deg = (pose.localRotRad[torsoIdx] * 180) / Math.PI;
          const lo = Math.min(v0, v1) - 1e-3;
          const hi = Math.max(v0, v1) + 1e-3;
          expect(deg).toBeGreaterThanOrEqual(lo);
          expect(deg).toBeLessThanOrEqual(hi);

          const norm = normalizeClipTime(queryTime, clip.duration, loop);
          expect(norm).toBeGreaterThanOrEqual(0);
          expect(norm).toBeLessThanOrEqual(clip.duration);
        },
      ),
    );
  });

  it('fires each clip event strictly once per crossing, including across loop wraps', async () => {
    await check(
      'anim.events-once-per-crossing',
      fc.property(
        fc.integer({ min: 1, max: 4 }),
        fc.integer({ min: 12, max: 90 }),
        (loops, stepsPerLoop) => {
          const rigDef = makeTestRig();
          const rig = compileRig(rigDef);
          const duration = 1.0;
          const clipDef = ClipSchema.parse({
            schemaVersion: 1,
            id: 'ev_loop',
            rigId: rigDef.id,
            duration,
            loop: true,
            events: [
              { time: 0.1, name: 'step_a', cueId: 'footstep_stone' },
              { time: 0.55, name: 'step_b', cueId: 'footstep_stone' },
              { time: 0.95, name: 'step_c', cueId: 'parry_clang' },
            ],
          });
          const clip = compileClip(clipDef, rigDef, rig);
          const player = new RigPlayer(rig, [clip]);
          player.play('ev_loop');

          const counts = new Map<string, number>();
          const dt = duration / stepsPerLoop;
          const totalSteps = loops * stepsPerLoop;
          for (let s = 0; s < totalSteps; s++) {
            player.update(dt, (ev) => {
              counts.set(ev.name, (counts.get(ev.name) ?? 0) + 1);
            });
          }

          expect(counts.get('step_a')).toBe(loops);
          expect(counts.get('step_b')).toBe(loops);
          expect(counts.get('step_c')).toBe(loops);

          // Direct collectCrossedEvents wrap check across 0.9 -> 0.15
          const pose = createPoseState(rig);
          const fired = collectCrossedEvents(clip, 0.9, 0.15, true, false, pose);
          expect(fired).toBe(2); // step_c (0.95) and step_a (0.10)
        },
      ),
    );
  });

  it('blends between two clips continuously and matches endpoints at weight 0 and 1', async () => {
    await check(
      'anim.blend-weights',
      fc.property(
        fc.double({ min: -80, max: 80, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -80, max: 80, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
        (aDeg, bDeg, w) => {
          const rigDef = makeTestRig();
          const rig = compileRig(rigDef);
          const makeClip = (id: string, deg: number): ClipDefinition =>
            ClipSchema.parse({
              schemaVersion: 1,
              id,
              rigId: rigDef.id,
              duration: 1.0,
              loop: true,
              bones: { torso: { rotate: [{ time: 0, value: deg, easing: 'linear' }] } },
            });
          const clipA = compileClip(makeClip('a', aDeg), rigDef, rig);
          const clipB = compileClip(makeClip('b', bDeg), rigDef, rig);

          const p0 = createPoseState(rig);
          sampleClipInto(rig, clipA, 0.5, p0.localX, p0.localY, p0.localRotRad, p0.localScaleX, p0.localScaleY);
          sampleClipInto(rig, clipB, 0.5, p0.blendX, p0.blendY, p0.blendRotRad, p0.blendScaleX, p0.blendScaleY);
          blendLocalPoses(p0, rig.boneCount, 0);

          const p1 = createPoseState(rig);
          sampleClipInto(rig, clipA, 0.5, p1.localX, p1.localY, p1.localRotRad, p1.localScaleX, p1.localScaleY);
          sampleClipInto(rig, clipB, 0.5, p1.blendX, p1.blendY, p1.blendRotRad, p1.blendScaleX, p1.blendScaleY);
          blendLocalPoses(p1, rig.boneCount, 1);

          const pm = createPoseState(rig);
          sampleClipInto(rig, clipA, 0.5, pm.localX, pm.localY, pm.localRotRad, pm.localScaleX, pm.localScaleY);
          sampleClipInto(rig, clipB, 0.5, pm.blendX, pm.blendY, pm.blendRotRad, pm.blendScaleX, pm.blendScaleY);
          blendLocalPoses(pm, rig.boneCount, w);

          const torsoIdx = rig.boneNameToIndex.get('torso')!;
          expect((p0.localRotRad[torsoIdx] * 180) / Math.PI).toBeCloseTo(aDeg, 3);
          expect((p1.localRotRad[torsoIdx] * 180) / Math.PI).toBeCloseTo(bDeg, 3);
          const midDeg = (pm.localRotRad[torsoIdx] * 180) / Math.PI;
          expect(midDeg).toBeGreaterThanOrEqual(Math.min(aDeg, bDeg) - 1e-2);
          expect(midDeg).toBeLessThanOrEqual(Math.max(aDeg, bDeg) + 1e-2);
        },
      ),
    );
  });

  it('compiles and solves the production warrior rig and all six clips without non-finite transforms', async () => {
    const rigDef = RigSchema.parse(
      JSON.parse(readFileSync(join(repoRoot, 'content/rigs/warrior.rig.json'), 'utf8')),
    );
    const rig = compileRig(rigDef);
    const clipNames = ['idle', 'walk', 'attack', 'hurt', 'die', 'pickup'] as const;
    const compiledClips = clipNames.map((name) => {
      const def = ClipSchema.parse(
        JSON.parse(readFileSync(join(repoRoot, `content/anims/warrior/${name}.anim.json`), 'utf8')),
      );
      return compileClip(def, rigDef, rig);
    });
    const player = new RigPlayer(rig, compiledClips);

    await check(
      'anim.warrior-all-clips-finite',
      fc.property(
        fc.constantFrom(...clipNames),
        fc.double({ min: 0, max: 3, noNaN: true, noDefaultInfinity: true }),
        (clipId, t) => {
          player.play(clipId, 0);
          player.seek(t);
          for (const v of player.pose.worldTransforms) expect(Number.isFinite(v)).toBe(true);
          for (const v of player.pose.socketWorld) expect(Number.isFinite(v)).toBe(true);
        },
      ),
    );
  });
});
