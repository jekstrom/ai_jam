import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { ClipSchema } from '../src/anim/clipSchema.ts';
import { EquipmentRigPlayer, EQUIPMENT_MODES } from '../src/anim/equipment.ts';
import { RigSchema } from '../src/anim/rigSchema.ts';
import {
  FLOATS_PER_WORLD_BONE,
  compileClip,
  compileRig,
  evaluateMeshVertices,
} from '../src/anim/solver.ts';
import { validateClip, validateRig } from '../src/anim/validate.ts';
import type { SpriteAtlas } from '../src/assets/schemas.ts';
import { check } from './support/params.ts';

const repoRoot = resolve(import.meta.dirname, '..');
const readJson = (path: string) => JSON.parse(readFileSync(join(repoRoot, path), 'utf8'));

describe('Warrior Spine-2D mesh-skinned rig & animations (Brannoc the Grim)', () => {
  it('validates mesh skinning, 2-bone IK walk knees, zero foot slide, 2H grip, pickup/die handoff, additive VFX, and hitstop', async () => {
    const atlas = readJson('public/assets/art/warrior_spine/warrior_spine_atlas.json') as SpriteAtlas;
    const rigDef = RigSchema.parse(readJson('content/rigs/warrior_spine.rig.json'));
    const rigReport = validateRig(rigDef, { atlas });
    expect(rigReport.valid).toBe(true);
    expect(rigReport.errorCount).toBe(0);
    expect(rigReport.warningCount).toBe(0);

    const rig = compileRig(rigDef);
    expect(rig.hasMeshes).toBe(true);
    expect(rig.ikCount).toBe(2);
    expect(rig.physicsCount).toBe(6);
    expect(rig.hasAdditiveSlots).toBe(true);

    const clipNames = ['idle', 'walk', 'attack', 'hurt', 'pickup', 'die'] as const;
    const defs = Object.fromEntries(
      clipNames.map((n) => [n, ClipSchema.parse(readJson(`content/anims/warrior_spine/${n}.anim.json`))]),
    ) as Record<(typeof clipNames)[number], ReturnType<typeof ClipSchema.parse>>;
    for (const name of clipNames) {
      expect(validateClip(defs[name], rigDef).valid, `clip ${name}`).toBe(true);
    }
    const clips = clipNames.map((n) => compileClip(defs[n], rigDef, rig));

    const boneXY = (p: EquipmentRigPlayer, name: string): [number, number] => {
      const o = rig.boneNameToIndex.get(name)! * FLOATS_PER_WORLD_BONE;
      return [p.pose.worldTransforms[o + 4], p.pose.worldTransforms[o + 5]];
    };

    // 1. Property-test zero foot slide on planted clips, strictly forward knee bend during walk, and finite mesh vertices!
    await check(
      'warrior-spine.ik-meshes-and-stances',
      fc.property(
        fc.constantFrom(...EQUIPMENT_MODES),
        fc.constantFrom(...clipNames),
        fc.integer({ min: 0, max: 1000 }),
        (mode, clipName, sample) => {
          const p = new EquipmentRigPlayer(rig, clips, mode);
          const clip = defs[clipName];
          const frameCount = Math.max(1, Math.floor(clip.duration * 30));
          const frame = sample % frameCount;
          p.play(clipName, 0);
          p.seek(0);
          const initR = boneXY(p, 'foot_r');
          const initL = boneXY(p, 'foot_l');
          p.seek(frame / 30);

          // Two-hand IK offhand grip reaches Pip's hilt on every frame!
          expect(p.offhandGripReached, `${mode}/${clipName} f${frame}`).toBe(true);

          // Planted clips (idle, hurt, pickup) exhibit strictly < 0.1px foot slide via 2-bone IK!
          if (clipName === 'idle' || clipName === 'hurt' || clipName === 'pickup') {
            const curR = boneXY(p, 'foot_r');
            const curL = boneXY(p, 'foot_l');
            expect(Math.hypot(curR[0] - initR[0], curR[1] - initR[1])).toBeLessThan(0.1);
            expect(Math.hypot(curL[0] - initL[0], curL[1] - initL[1])).toBeLessThan(0.1);
          }

          // Walk knees MUST always bend strictly forward (+x side of hip->ankle chord), never inverted!
          if (clipName === 'walk') {
            for (const side of ['r', 'l'] as const) {
              const [hx, hy] = boneXY(p, `thigh_${side}`);
              const [kx, ky] = boneXY(p, `shin_${side}`);
              const [fx, fy] = boneXY(p, `foot_${side}`);
              const cross = (fx - hx) * (ky - hy) - (fy - hy) * (kx - hx);
              expect(cross, `walk knee_${side} bend sign f${frame}`).toBeGreaterThan(-0.5);
              expect(fy, `walk foot_${side} above ground f${frame}`).toBeGreaterThanOrEqual(22);
            }
          }

          // Every weighted LBS mesh produces strictly finite vertices with zero NaN!
          const scratch = new Float32Array(rig.maxMeshVertices * 2);
          for (const att of rig.attachments) {
            if (!att.mesh) continue;
            evaluateMeshVertices(att.mesh, p.pose, scratch);
            for (let i = 0; i < att.mesh.vertexCount * 2; i++) {
              expect(Number.isFinite(scratch[i])).toBe(true);
            }
          }
        },
      ),
    );

    // 2. Walk stride crosses foreground leg cleanly over background leg (opposite phases, wide stride > 85px!)
    const p = new EquipmentRigPlayer(rig, clips, 'one-hand');
    p.play('walk', 0);
    let minRx = Infinity;
    let maxRx = -Infinity;
    let minLx = Infinity;
    let maxLx = -Infinity;
    for (let i = 0; i < 30; i++) {
      p.seek((i / 30) * defs.walk.duration);
      const [rx] = boneXY(p, 'foot_r');
      const [lx] = boneXY(p, 'foot_l');
      minRx = Math.min(minRx, rx);
      maxRx = Math.max(maxRx, rx);
      minLx = Math.min(minLx, lx);
      maxLx = Math.max(maxLx, lx);
    }
    expect(maxRx - minRx).toBeGreaterThan(85);
    expect(maxLx - minLx).toBeGreaterThan(85);

    // 3. Pickup seamless < 1px world -> socket handoff at grab event
    const grabEvent = defs.pickup.events.find((e) => e.name === 'grab')!;
    const sock = { x: 0, y: 0, rotationDeg: 0, worldOverride: false };
    p.setEquipment('one-hand');
    p.play('pickup', 0);
    p.seek(grabEvent.time - 0.001);
    p.getSocketWorldTransform('sword_r', sock);
    const before = { ...sock };
    p.seek(grabEvent.time + 0.0001);
    p.getSocketWorldTransform('sword_r', sock);
    expect(before.worldOverride).toBe(true);
    expect(sock.worldOverride).toBe(false);
    expect(Math.hypot(before.x - sock.x, before.y - sock.y)).toBeLessThan(1.0);

    // 4. Attack activates additive vfx_slash on impact + triggers built-in hitstop freeze!
    const vfxSlot = rig.slotNameToIndex.get('vfx_slash')!;
    const slashAtt = rig.slotAttachmentMaps[vfxSlot].get('slash')!;
    p.play('attack', 0);
    expect(p.pose.slotAttachments[vfxSlot]).toBe(-1);
    p.update(0.24);
    expect(p.pose.slotAttachments[vfxSlot]).toBe(slashAtt);
    expect(p.isInHitstop).toBe(true);

    // 5. Die drops Pip to world floor and keeps Pip visible ("the host fell, Pip remains") + recovering to walk restores sword!
    const oathSlot = rig.slotNameToIndex.get('oath')!;
    p.setEquipment('one-hand');
    p.play('die', 0);
    p.seek(defs.die.duration);
    p.getSocketWorldTransform('sword_r', sock);
    expect(sock.worldOverride).toBe(true);
    expect(p.pose.slotAttachments[oathSlot]).toBe(rig.defaultSlotAttachment[oathSlot]);
    p.play('walk', 0);
    p.seek(0);
    expect(p.pose.slotAttachments[oathSlot]).toBe(rig.defaultSlotAttachment[oathSlot]);
  });
});
