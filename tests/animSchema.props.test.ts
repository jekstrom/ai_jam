import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { RigSchema, type RigDefinition } from '../src/anim/rigSchema.ts';
import { ClipSchema, type ClipDefinition } from '../src/anim/clipSchema.ts';
import { validateClip, validateRig } from '../src/anim/validate.ts';
import { check } from './support/params.ts';
import { ContentIdSchema } from '../src/content/ids.ts';

function arbValidRig(): fc.Arbitrary<RigDefinition> {
  return fc
    .integer({ min: 2, max: 12 })
    .chain((boneCount) => {
      const names = Array.from({ length: boneCount }, (_, i) => (i === 0 ? 'pelvis' : `bone_${i}`));
      const parentChoices = names.map((_, i) =>
        i === 0 ? fc.constant(null) : fc.integer({ min: 0, max: i - 1 }).map((p) => names[p]),
      );
      return fc.tuple(
        fc.tuple(...parentChoices),
        fc.array(
          fc.record({
            x: fc.double({ min: -200, max: 200, noNaN: true, noDefaultInfinity: true }),
            y: fc.double({ min: -200, max: 200, noNaN: true, noDefaultInfinity: true }),
            rotation: fc.double({ min: -180, max: 180, noNaN: true, noDefaultInfinity: true }),
            scaleX: fc.double({ min: 0.25, max: 3, noNaN: true, noDefaultInfinity: true }),
            scaleY: fc.double({ min: 0.25, max: 3, noNaN: true, noDefaultInfinity: true }),
            length: fc.double({ min: 0, max: 120, noNaN: true, noDefaultInfinity: true }),
          }),
          { minLength: boneCount, maxLength: boneCount },
        ),
        fc.double({ min: 1, max: 128, noNaN: true, noDefaultInfinity: true }),
      ).map(([parents, transforms, ppu]) => {
        const bones = names.map((name, i) => ({
          name,
          parent: parents[i],
          ...transforms[i],
        }));
        const slots = names.map((name) => ({
          name,
          bone: name,
          attachment: 'base',
        }));
        const attachments: RigDefinition['attachments'] = {};
        for (const name of names) {
          attachments[name] = {
            base: {
              part: `hero/${name}`,
              x: 0,
              y: 0,
              rotation: 0,
              scaleX: 1,
              scaleY: 1,
              pivotX: 16,
              pivotY: 16,
            },
          };
        }
        return RigSchema.parse({
          schemaVersion: 1,
          id: 'test_hero',
          pixelsPerUnit: ppu,
          bones,
          slots,
          attachments,
          skins: {
            alt: { [names[1]]: null },
          },
          sockets: {
            sword_r: { bone: names[boneCount - 1], x: 4, y: 0, rotation: 0, locked: true, part: 'oath' },
          },
        });
      });
    });
}

describe('skeletal rig and clip schema validation properties', () => {
  it('accepts every generated valid tree rig and produces a topological boneOrder', async () => {
    await check('rig.valid-tree', fc.property(arbValidRig(), (rig) => {
      const report = validateRig(rig);
      expect(report.valid).toBe(true);
      expect(report.errorCount).toBe(0);
      expect(report.boneOrder).toHaveLength(rig.bones.length);

      // Every parent must appear before its child in boneOrder.
      const pos = new Map<string, number>();
      report.boneOrder.forEach((boneIdx, orderIdx) => {
        pos.set(rig.bones[boneIdx].name, orderIdx);
      });
      for (const bone of rig.bones) {
        if (bone.parent) {
          expect(pos.get(bone.parent)!).toBeLessThan(pos.get(bone.name)!);
        }
      }
    }));
  });

  it('rejects rigs with missing root, multiple roots, missing parent, or cycles', async () => {
    await check('rig.invalid-hierarchy', fc.property(
      arbValidRig(),
      fc.constantFrom('multiple_roots', 'missing_parent', 'self_cycle', 'two_cycle', 'unlocked_sword'),
      (rig, mutation) => {
        const broken: RigDefinition = structuredClone(rig);
        if (mutation === 'multiple_roots') {
          broken.bones[1].parent = null;
        } else if (mutation === 'missing_parent') {
          broken.bones[1].parent = 'nonexistent_bone';
        } else if (mutation === 'self_cycle') {
          broken.bones[1].parent = broken.bones[1].name;
        } else if (mutation === 'two_cycle') {
          broken.bones[0].parent = broken.bones[1].name;
          broken.bones[1].parent = broken.bones[0].name;
        } else if (mutation === 'unlocked_sword') {
          broken.sockets.sword_r.locked = false;
        }
        const report = validateRig(broken);
        expect(report.valid).toBe(false);
        expect(report.errorCount).toBeGreaterThan(0);
      },
    ));
  });

  it('rejects clips with unknown bones, unsorted keyframes, or times outside duration', async () => {
    await check('clip.invalid-structure', fc.property(
      arbValidRig(),
      fc.double({ min: 0.2, max: 5, noNaN: true, noDefaultInfinity: true }),
      fc.constantFrom('unknown_bone', 'unsorted_keys', 'past_duration', 'rig_mismatch'),
      (rig, duration, mutation) => {
        const base: ClipDefinition = ClipSchema.parse({
          schemaVersion: 1,
          id: 'test_clip',
          rigId: rig.id,
          duration,
          loop: true,
          bones: {
            [rig.bones[0].name]: {
              rotate: [
                { time: 0, value: 0, easing: 'linear' },
                { time: duration, value: 15, easing: 'sineInOut' },
              ],
            },
          },
        });
        expect(validateClip(base, rig).valid).toBe(true);

        const broken: ClipDefinition = structuredClone(base);
        if (mutation === 'unknown_bone') {
          broken.bones.phantom_bone = { rotate: [{ time: 0, value: 1, easing: 'linear' }] };
        } else if (mutation === 'unsorted_keys') {
          broken.bones[rig.bones[0].name].rotate = [
            { time: duration, value: 10, easing: 'linear' },
            { time: 0, value: 0, easing: 'linear' },
          ];
        } else if (mutation === 'past_duration') {
          broken.bones[rig.bones[0].name].rotate = [
            { time: 0, value: 0, easing: 'linear' },
            { time: duration + 0.5, value: 10, easing: 'linear' },
          ];
        } else if (mutation === 'rig_mismatch') {
          broken.rigId = ContentIdSchema.parse('other_rig');
        }
        const report = validateClip(broken, rig);
        expect(report.valid).toBe(false);
        expect(report.errorCount).toBeGreaterThan(0);
      },
    ));
  });
});
