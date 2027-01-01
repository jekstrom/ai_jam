import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { ClipSchema } from '../src/anim/clipSchema.ts';
import { EquipmentRigPlayer, EQUIPMENT_MODES } from '../src/anim/equipment.ts';
import {
  evaluateHybridPose,
  evaluateIdleLayerTransforms,
  HYBRID_CLIP_DURATIONS,
  SORCERESS_HYBRID_POSES,
  SORCERESS_IDLE_LAYERS,
  WARRIOR_HYBRID_POSES,
  WARRIOR_IDLE_LAYERS,
  type HybridClipId,
} from '../src/anim/hybridPosePlayer.ts';
import { RigSchema } from '../src/anim/rigSchema.ts';
import { compileClip, compileRig } from '../src/anim/solver.ts';
import { loadAtlasFromFiles } from '../tools/anim/preview.ts';
import { measureSorceress } from '../tools/anim/authorSorceress.ts';
import { check } from './support/params.ts';

const repoRoot = resolve(import.meta.dirname, '..');
const readJson = (path: string) => JSON.parse(readFileSync(join(repoRoot, path), 'utf8'));

describe('sorceress Slay-the-Spire animations & equipment stances', () => {
  it('enforces ground contact, zero foot slide, joint integrity, pickup/die sword handoff, and 100% two-hand grip across all stances', async () => {
    const rigDef = RigSchema.parse(readJson('content/rigs/sorceress.rig.json'));
    const rig = compileRig(rigDef);
    const clipNames = ['idle', 'walk', 'attack', 'hurt', 'die', 'pickup'] as const;
    const definitions = Object.fromEntries(
      clipNames.map((name) => [
        name,
        ClipSchema.parse(readJson(`content/anims/sorceress/${name}.anim.json`)),
      ]),
    ) as Record<(typeof clipNames)[number], ReturnType<typeof ClipSchema.parse>>;
    const compiledClips = clipNames.map((name) => compileClip(definitions[name], rigDef, rig));

    const atlas = loadAtlasFromFiles(
      join(repoRoot, 'public/assets/art/sorceress/sorceress_atlas.json'),
      join(repoRoot, 'public/assets/art/sorceress/sorceress_atlas.png'),
    );
    const m = measureSorceress(rigDef, atlas);

    // Verify all 3 equipment stances across every frame at 30fps.
    const socket = { x: 0, y: 0, rotationDeg: 0, worldOverride: false };
    for (const mode of EQUIPMENT_MODES) {
      const player = new EquipmentRigPlayer(rig, compiledClips, mode);
      for (const name of clipNames) {
        player.setEquipment(mode);
        player.play(name, 0);
        const duration = definitions[name].duration;
        for (let frame = 0; frame <= Math.ceil(duration * 30); frame++) {
          player.seek(Math.min(duration, frame / 30));

          // Two-hand IK grip must reach the offhand hilt socket on every frame when equipped two-hand.
          expect(player.offhandGripReached, `${mode}/${name} frame ${frame}`).toBe(true);

          // Pip must never clip below the stone floor when visible.
          expect(player.getSocketWorldTransform('sword_r', socket)).toBe(true);
          const rad = (socket.rotationDeg * Math.PI) / 180;
          for (const p of m.swordOutline) {
            const worldY = socket.y + Math.sin(rad) * p.x + Math.cos(rad) * p.y;
            expect(worldY, `${mode}/${name} sword at frame ${frame}`).toBeGreaterThanOrEqual(m.ground - 1.0);
          }
        }
      }
    }

    // Verify open vs grip hand attachment swaps in each equipment stance.
    const handRSlot = rig.slotNameToIndex.get('hand_r')!;
    const handLSlot = rig.slotNameToIndex.get('hand_l')!;
    const oathSlot = rig.slotNameToIndex.get('oath')!;
    const player = new EquipmentRigPlayer(rig, compiledClips, 'empty');
    player.play('idle', 0);
    player.seek(0);
    expect(player.pose.slotAttachments[handRSlot]).toBe(rig.slotAttachmentMaps[handRSlot].get('open'));
    expect(player.pose.slotAttachments[handLSlot]).toBe(rig.slotAttachmentMaps[handLSlot].get('open'));
    expect(player.pose.slotAttachments[oathSlot]).toBe(-1);

    player.setEquipment('one-hand');
    expect(player.pose.slotAttachments[handRSlot]).toBe(rig.slotAttachmentMaps[handRSlot].get('grip'));
    expect(player.pose.slotAttachments[handLSlot]).toBe(rig.slotAttachmentMaps[handLSlot].get('open'));
    expect(player.pose.slotAttachments[oathSlot]).toBe(rig.defaultSlotAttachment[oathSlot]);

    player.setEquipment('two-hand');
    expect(player.pose.slotAttachments[handRSlot]).toBe(rig.slotAttachmentMaps[handRSlot].get('grip'));
    expect(player.pose.slotAttachments[handLSlot]).toBe(rig.slotAttachmentMaps[handLSlot].get('grip'));
    expect(player.pose.slotAttachments[oathSlot]).toBe(rig.defaultSlotAttachment[oathSlot]);
    expect(player.offhandGripReached).toBe(true);

    // Property-test grounded feet, zero foot slide on planted clips, and exact joint connectivity.
    const bonePoint = (p: EquipmentRigPlayer, name: string, x = 0, y = 0): [number, number] => {
      const o = rig.boneNameToIndex.get(name)! * 6;
      const w = p.pose.worldTransforms;
      return [w[o] * x + w[o + 2] * y + w[o + 4], w[o + 1] * x + w[o + 3] * y + w[o + 5]];
    };

    await check(
      'anim.sorceress-ground-and-joints',
      fc.property(
        fc.constantFrom(...EQUIPMENT_MODES),
        fc.constantFrom(...clipNames),
        fc.integer({ min: 0, max: 1000 }),
        (mode, name, sample) => {
          const p = new EquipmentRigPlayer(rig, compiledClips, mode);
          const clip = definitions[name];
          const frames = Math.max(1, Math.floor(clip.duration * 30));
          const frame = sample % frames;
          p.play(name, 0);
          p.seek(0);
          const initialFeet = (['foot_l', 'foot_r'] as const).map((n) => bonePoint(p, n));
          p.seek(frame / 30);

          for (const [idx, foot] of (['foot_l', 'foot_r'] as const).entries()) {
            const side = foot === 'foot_l' ? 'l' : 'r';
            for (const pt of m.footOutlines[side]) {
              const world = bonePoint(p, foot, pt.x, pt.y);
              expect(world[1], `${mode}/${name} ${foot} frame ${frame}`).toBeGreaterThanOrEqual(m.ground - 1.0);
            }
            if (name === 'idle' || name === 'attack' || name === 'hurt' || name === 'pickup') {
              const cur = bonePoint(p, foot);
              expect(
                Math.hypot(cur[0] - initialFeet[idx][0], cur[1] - initialFeet[idx][1]),
                `${mode}/${name} ${foot} sliding frame ${frame}`,
              ).toBeLessThan(1.0);
            }
          }

          for (const bone of rigDef.bones) {
            if (!bone.parent) continue;
            const actual = bonePoint(p, bone.name);
            const expected = bonePoint(p, bone.parent, bone.x, bone.y);
            expect(
              Math.hypot(actual[0] - expected[0], actual[1] - expected[1]),
              `${mode}/${name} joint ${bone.name} frame ${frame}`,
            ).toBeLessThan(0.05);
          }
        },
      ),
    );

    // Pickup handoff: Pip switches seamlessly from world floor -> hand socket on grab frame.
    const pickup = definitions.pickup;
    const attach = pickup.socketOverrides.sword_r.find((k) => k.mode === 'socket')!;
    const grabEvent = pickup.events.find((e) => e.name === 'grab')!;
    expect(grabEvent.time).toBe(attach.time);
    player.setEquipment('two-hand');
    player.play('pickup', 0);
    player.seek(attach.time - 0.001);
    player.getSocketWorldTransform('sword_r', socket);
    const before = { ...socket };
    player.seek(attach.time + 1e-5);
    player.getSocketWorldTransform('sword_r', socket);
    expect(before.worldOverride).toBe(true);
    expect(socket.worldOverride).toBe(false);
    expect(Math.hypot(before.x - socket.x, before.y - socket.y)).toBeLessThan(1.0);

    // Die drop: Pip detaches to world floor and stays visible resting on the stone ("the host fell, Pip remains").
    player.setEquipment('one-hand');
    player.play('die', 0);
    player.seek(definitions.die.duration);
    player.getSocketWorldTransform('sword_r', socket);
    expect(socket.worldOverride).toBe(true);
    expect(player.pose.slotAttachments[oathSlot]).toBe(rig.defaultSlotAttachment[oathSlot]);
  });

  it('evaluates hybrid key-pose swaps, VFX arcs, hurt flash, and verifies all 9 promoted pose sprites exist', () => {
    for (const meta of Object.values(SORCERESS_HYBRID_POSES)) {
      const fullPath = join(repoRoot, 'public', meta.relPath);
      expect(existsSync(fullPath), `Missing promoted hybrid pose sprite: ${fullPath}`).toBe(true);
    }

    const clips: readonly HybridClipId[] = ['idle', 'walk', 'attack', 'hurt', 'die', 'pickup'];
    for (const mode of EQUIPMENT_MODES) {
      for (const clip of clips) {
        const dur = HYBRID_CLIP_DURATIONS[clip];
        const mid = evaluateHybridPose(clip, dur * 0.4, mode, false);
        expect(SORCERESS_HYBRID_POSES[mid.poseId]).toBeDefined();
      }
    }

    // Attack swaps to stance-specific attack key pose + fires live VFX at impact window (t = 0.18s)
    const atk1h = evaluateHybridPose('attack', 0.18, 'one-hand');
    expect(atk1h.poseId).toBe('attack_one_hand');
    expect(atk1h.vfxKind).toBe('slash_1h');
    expect(atk1h.offsetX).toBeGreaterThan(0.1);

    const atk2h = evaluateHybridPose('attack', 0.18, 'two-hand');
    expect(atk2h.poseId).toBe('attack_two_hand');
    expect(atk2h.vfxKind).toBe('slash_2h');

    const atkEmpty = evaluateHybridPose('attack', 0.18, 'empty');
    expect(atkEmpty.poseId).toBe('attack_empty');
    expect(atkEmpty.vfxKind).toBe('arcane_blast');

    // Hurt snaps backward with white/crimson flash
    const hurt = evaluateHybridPose('hurt', 0.04, 'one-hand');
    expect(hurt.poseId).toBe('hurt');
    expect(hurt.offsetX).toBeLessThan(0);
    expect(hurt.flashAlpha).toBeGreaterThan(0.1);

    // Die settles in fallen pose
    const died = evaluateHybridPose('die', 0.85, 'one-hand');
    expect(died.poseId).toBe('die');

    // Pickup transitions empty -> kneel pickup with glint -> equipped idle
    const pick = evaluateHybridPose('pickup', 0.36, 'two-hand');
    expect(pick.poseId).toBe('pickup');
    expect(pick.vfxKind).toBe('pickup_glint');
    const picked = evaluateHybridPose('pickup', 0.72, 'two-hand');
    expect(picked.poseId).toBe('idle_two_hand');

    // Multi-layer Darkest-Dungeon idle puppets: all 17 sliced layer PNGs exist & move independently
    for (const layers of Object.values(SORCERESS_IDLE_LAYERS)) {
      for (const layer of layers) {
        const fullPath = join(repoRoot, 'public', layer.relPath);
        expect(existsSync(fullPath), `Missing promoted idle layer sprite: ${fullPath}`).toBe(true);
      }
    }
    // Warrior hybrid key poses (9) and multi-layer Darkest-Dungeon idle puppets (17)
    for (const meta of Object.values(WARRIOR_HYBRID_POSES)) {
      const fullPath = join(repoRoot, 'public', meta.relPath);
      expect(existsSync(fullPath), `Missing promoted warrior hybrid pose sprite: ${fullPath}`).toBe(true);
    }
    for (const layers of Object.values(WARRIOR_IDLE_LAYERS)) {
      for (const layer of layers) {
        const fullPath = join(repoRoot, 'public', layer.relPath);
        expect(existsSync(fullPath), `Missing promoted warrior idle layer sprite: ${fullPath}`).toBe(true);
      }
    }
    const idleSample = evaluateHybridPose('idle', 0.7, 'one-hand', false);
    expect(idleSample.useLayeredIdle).toBe(true);
    expect(idleSample.scaleX).toBe(1);
    expect(idleSample.scaleY).toBe(1);

    // Hair, cloak, torso, legs, and arms must have distinct rotations across the cycle (no single-body squish)
    let maxHairVsTorso = 0;
    let maxCloakVsLegs = 0;
    let maxArmsDiff = 0;
    for (let i = 0; i < 8; i++) {
      const tr = evaluateIdleLayerTransforms((i / 8) * Math.PI * 2, false);
      maxHairVsTorso = Math.max(maxHairVsTorso, Math.abs(tr.hair_back.rotationRad - tr.torso_head.rotationRad));
      maxCloakVsLegs = Math.max(maxCloakVsLegs, Math.abs(tr.skirt_cloak.rotationRad - tr.legs.rotationRad));
      maxArmsDiff = Math.max(maxArmsDiff, Math.abs(tr.arm_lead.rotationRad - tr.arm_offhand.rotationRad));
      // Safe Darkest-Dungeon angle bounds (<= 6° so seams never pop)
      for (const part of Object.values(tr)) {
        expect(Math.abs(part.rotationRad)).toBeLessThanOrEqual(0.11);
      }
    }
    expect(maxHairVsTorso).toBeGreaterThan(0.05);
    expect(maxCloakVsLegs).toBeGreaterThan(0.07);
    expect(maxArmsDiff).toBeGreaterThan(0.02);

    // Darkest-Dungeon 2-bone articulated walk: opposite thigh swings + backward knee bend (never hyperextended forward)
    for (const charId of ['sorceress', 'warrior'] as const) {
      const walkPassing = evaluateIdleLayerTransforms(0, false, true, charId);
      expect(walkPassing.shin_front.rotationRad).toBeGreaterThan(0.4); // knee bends backward on forward swing
      expect(walkPassing.shin_back.rotationRad).toBeGreaterThanOrEqual(0);
      const walkContact = evaluateIdleLayerTransforms(Math.PI * 0.5, false, true, charId);
      expect(walkContact.thigh_front.rotationRad).toBeLessThan(-0.2); // front thigh swings forward
      expect(walkContact.thigh_back.rotationRad).toBeGreaterThan(0.2); // back thigh pushes backward
    }
  });
});
