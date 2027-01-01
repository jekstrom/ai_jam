import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { buildRigFromParts } from '../src/anim/fromParts.ts';
import { RigPlayer } from '../src/anim/player.ts';
import { PartsSidecarSchema, RigSchema } from '../src/anim/rigSchema.ts';
import { ClipSchema } from '../src/anim/clipSchema.ts';
import { compileClip, compileRig } from '../src/anim/solver.ts';
import { check } from './support/params.ts';

const root = resolve(import.meta.dirname, '..');
const ids = ['warrior', 'dark_knight', 'goblin', 'ranger', 'thief', 'sorceress'] as const;
const clipNames = ['idle', 'walk', 'attack', 'hurt', 'die', 'pickup'];
const readJson = (path: string) => JSON.parse(readFileSync(join(root, path), 'utf8'));

describe('split belt properties', () => {
  it('draws the rear belt behind the torso and hides both belt parts in skins without a belt', async () => {
    await check(
      'anim.split-belt',
      fc.property(
        fc.constantFrom(...ids),
        fc.integer({ min: 0, max: 30 }),
        fc.constantFrom(...clipNames),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.boolean(),
        fc.constantFrom('default', 'unarmored', 'cloak_only'),
        (id, position, clipName, fraction, hideCustom, skinName) => {
          const sidecar = PartsSidecarSchema.parse(readJson('public/assets/art/' + id + '/' + id + '.parts.json'));
          const saved = RigSchema.parse(readJson('content/rigs/' + id + '.rig.json'));
          const savedOrder = saved.slots.map((s) => s.name);
          expect(savedOrder.indexOf('belt_back')).toBeGreaterThan(savedOrder.indexOf('pelvis'));
          expect(savedOrder.indexOf('torso')).toBeGreaterThan(savedOrder.indexOf('belt_back'));

          sidecar.drawOrder = sidecar.drawOrder.filter((s) => s !== 'belt_back');
          sidecar.drawOrder.splice(position % (sidecar.drawOrder.length + 1), 0, 'belt_back');
          const existing = structuredClone(saved);
          existing.skins.custom = { belt: hideCustom ? null : 'default' };
          const def = buildRigFromParts(sidecar, existing);
          expect(def.bones).toEqual(saved.bones);
          expect(def.constraints).toEqual(saved.constraints);

          const rig = compileRig(def);
          const clips = clipNames.map((name) =>
            compileClip(ClipSchema.parse(readJson('content/anims/' + id + '/' + name + '.anim.json')), def, rig),
          );
          const player = new RigPlayer(rig, clips);
          player.play(clipName);
          player.seek(fraction * clips[clipNames.indexOf(clipName)]!.duration);

          const back = rig.slotNameToIndex.get('belt_back')!;
          const front = rig.slotNameToIndex.get('belt')!;
          const torso = rig.slotNameToIndex.get('torso')!;
          const pelvis = rig.slotNameToIndex.get('pelvis')!;
          const order = Array.from(player.pose.drawOrder);
          expect(order.indexOf(back)).toBeGreaterThan(order.indexOf(pelvis));
          expect(order.indexOf(torso)).toBeGreaterThan(order.indexOf(back));
          expect(def.slots.find((s) => s.name === 'belt_back')!.bone).toBe('pelvis');

          expect(player.setSkin('cloak_only')).toBe(true);
          expect(player.pose.slotAttachments[back]).toBe(-1);
          expect(player.pose.slotAttachments[front]).toBe(-1);

          expect(player.setSkin('custom')).toBe(true);
          expect(player.pose.slotAttachments[back] === -1).toBe(hideCustom);
          expect(player.pose.slotAttachments[front] === -1).toBe(hideCustom);

          expect(player.setSkin(skinName)).toBe(true);
          expect(player.pose.slotAttachments[back] === -1).toBe(skinName === 'cloak_only');
          expect(player.pose.slotAttachments[front] === -1).toBe(skinName === 'cloak_only');
        },
      ),
      { numRuns: 30 },
    );
  });
});
