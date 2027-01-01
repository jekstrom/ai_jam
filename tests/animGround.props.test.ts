import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { ClipSchema } from '../src/anim/clipSchema.ts';
import { RigPlayer } from '../src/anim/player.ts';
import { RigSchema } from '../src/anim/rigSchema.ts';
import { compileClip, compileRig } from '../src/anim/solver.ts';
import { readImageFile } from '../tools/assets/png.ts';
import { check } from './support/params.ts';

const repoRoot = resolve(import.meta.dirname, '..');
const readJson = (path: string) => JSON.parse(readFileSync(join(repoRoot, path), 'utf8'));

describe('warrior animation ground contact', () => {
  it('keeps Oath and the feet above the floor and keeps authored joints connected', async () => {
    const rigDef = RigSchema.parse(readJson('content/rigs/warrior.rig.json'));
    const rig = compileRig(rigDef);
    const clipNames = ['idle', 'walk', 'attack', 'hurt', 'die', 'pickup'] as const;
    const definitions = Object.fromEntries(
      clipNames.map((name) => [
        name,
        ClipSchema.parse(readJson(`content/anims/warrior/${name}.anim.json`)),
      ]),
    ) as Record<(typeof clipNames)[number], ReturnType<typeof ClipSchema.parse>>;
    const player = new RigPlayer(
      rig,
      clipNames.map((name) => compileClip(definitions[name], rigDef, rig)),
    );

    const atlas = readJson('public/assets/art/warrior/warrior_atlas.json') as {
      frames: Record<string, { part?: string; x: number; y: number; w: number; h: number; pivotX: number; pivotY: number }>;
    };
    const image = readImageFile(join(repoRoot, 'public/assets/art/warrior/warrior_atlas.png'));
    const outlines: Record<string, number[][]> = {};
    for (const name of ['oath', 'foot_l', 'foot_r']) {
      const slot = rigDef.slots.find((s) => s.name === name)!;
      const attachment = rigDef.attachments[name][slot.attachment!]!;
      const frame = Object.values(atlas.frames).find((f) => f.part === attachment.part)!;
      const px = attachment.pivotX ?? frame.pivotX * frame.w;
      const py = attachment.pivotY ?? frame.pivotY * frame.h;
      const points: number[][] = [];
      for (let y = 0; y < frame.h; y++) {
        let left = -1;
        let right = -1;
        for (let x = 0; x < frame.w; x++) {
          if (image.data[((frame.y + y) * image.width + frame.x + x) * 4 + 3] >= 32) {
            if (left < 0) left = x;
            right = x;
          }
        }
        if (left >= 0) {
          points.push(
            [left - px, py - y],
            [right + 1 - px, py - y],
            [left - px, py - y - 1],
            [right + 1 - px, py - y - 1],
          );
        }
      }
      // Keep only the outer outline, which determines the lowest point at any rotation.
      points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const cross = (o: number[], a: number[], b: number[]) =>
        (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
      const lower: number[][] = [];
      const upper: number[][] = [];
      for (const p of points) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
        lower.push(p);
      }
      for (const p of [...points].reverse()) {
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
        upper.push(p);
      }
      outlines[name] = lower.slice(0, -1).concat(upper.slice(0, -1));
      expect(outlines[name].length).toBeGreaterThan(2);
    }

    const ground = -340;
    const socket = { x: 0, y: 0, rotationDeg: 0, worldOverride: false };
    const bonePoint = (name: string, x = 0, y = 0): number[] => {
      const o = rig.boneNameToIndex.get(name)! * 6;
      const w = player.pose.worldTransforms;
      return [w[o] * x + w[o + 2] * y + w[o + 4], w[o + 1] * x + w[o + 3] * y + w[o + 5]];
    };

    // Cover every frame at the preview rate as well as the properties sampled below.
    for (const name of clipNames) {
      player.play(name, 0);
      const duration = definitions[name].duration;
      for (let frame = 0; frame < Math.ceil(duration * 30); frame++) {
        player.seek(frame / 30);
        expect(player.getSocketWorldTransform('sword_r', socket)).toBe(true);
        const angle = (socket.rotationDeg * Math.PI) / 180;
        for (const [x, y] of outlines.oath) {
          const worldY = socket.y + Math.sin(angle) * x + Math.cos(angle) * y;
          expect(worldY, `${name} sword at frame ${frame}`).toBeGreaterThanOrEqual(ground - 0.5);
        }
      }
    }

    await check(
      'anim.warrior-ground-contact',
      fc.property(
        fc.constantFrom(...clipNames),
        fc.integer({ min: 0, max: 1000 }),
        (name, sample) => {
          const clip = definitions[name];
          const frames = Math.max(1, Math.floor(clip.duration * 30));
          const frame = sample % frames;
          player.play(name, 0);
          player.seek(0);
          const initialFeet = ['foot_l', 'foot_r'].map((n) => bonePoint(n));
          player.seek(frame / 30);

          expect(player.getSocketWorldTransform('sword_r', socket)).toBe(true);
          const angle = (socket.rotationDeg * Math.PI) / 180;
          for (const [x, y] of outlines.oath) {
            const worldY = socket.y + Math.sin(angle) * x + Math.cos(angle) * y;
            expect(worldY, `${name} sword at frame ${frame}`).toBeGreaterThanOrEqual(ground - 0.5);
          }
          for (const [index, foot] of ['foot_l', 'foot_r'].entries()) {
            const slot = rigDef.slots.find((s) => s.name === foot)!;
            const a = rigDef.attachments[foot][slot.attachment!]!;
            for (const [x, y] of outlines[foot]) {
              const rad = (a.rotation * Math.PI) / 180;
              const point = bonePoint(
                slot.bone,
                a.x + Math.cos(rad) * x - Math.sin(rad) * y,
                a.y + Math.sin(rad) * x + Math.cos(rad) * y,
              );
              expect(point[1], `${name} ${foot} at frame ${frame}`).toBeGreaterThanOrEqual(ground - 0.5);
            }
            if (name === 'idle' || name === 'attack' || name === 'hurt' || name === 'pickup') {
              const current = bonePoint(foot);
              expect(
                Math.hypot(current[0] - initialFeet[index][0], current[1] - initialFeet[index][1]),
                `${name} ${foot} sliding at frame ${frame}`,
              ).toBeLessThan(1);
            }
          }

          for (const bone of rigDef.bones) {
            if (!bone.parent) continue;
            // Breathing and hit reactions deliberately offset the torso and head a little.
            const procedural = clip.proceduralLayers.some(
              (layer) => layer.bone === bone.name && (layer.kind === 'breathe' || layer.kind === 'shake'),
            );
            if (procedural) continue;
            const actual = bonePoint(bone.name);
            const expected = bonePoint(bone.parent, bone.x, bone.y);
            expect(
              Math.hypot(actual[0] - expected[0], actual[1] - expected[1]),
              `${name} ${bone.name} joint at frame ${frame}`,
            ).toBeLessThan(0.05);
          }

          if (name === 'attack') {
            const torso = player.pose.worldRotRad[rig.boneNameToIndex.get('torso')!];
            const pelvis = player.pose.worldRotRad[rig.boneNameToIndex.get('pelvis')!];
            expect(Math.abs(((torso - pelvis) * 180) / Math.PI)).toBeLessThanOrEqual(35);
          }
        },
      ),
    );

    const pickup = definitions.pickup;
    const attach = pickup.socketOverrides.sword_r.find((k) => k.mode === 'socket')!;
    const clang = pickup.events.find((e) => e.cueId === 'parry_clang')!;
    expect(clang.time).toBe(attach.time);
    player.play('pickup', 0);
    player.seek(attach.time - 0.001);
    player.getSocketWorldTransform('sword_r', socket);
    const before = { ...socket };
    player.seek(attach.time);
    player.getSocketWorldTransform('sword_r', socket);
    expect(before.worldOverride).toBe(true);
    expect(socket.worldOverride).toBe(false);
    expect(Math.hypot(before.x - socket.x, before.y - socket.y)).toBeLessThan(1);
  });
});
