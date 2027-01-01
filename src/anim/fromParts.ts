/**
 * Converts an Art Director parts sidecar (PartsSidecar, e.g. warrior.parts.json)
 * into a validated RigDefinition.
 *
 * Coordinate conversion:
 * - Sidecar parts specify pivotPx in image pixels (top-left origin, y down) and
 *   childJoints with offsetFromPivotYUp in painted pixels (y up).
 * - Bones are built in y-up rig space directly from offsetFromPivotYUp.
 * - Pauldrons are separate bones parented to torso at shoulder_l/r with 0.6
 *   copyRotation constraints from upper_arm_l/r so spikes do not clip the head.
 * - The oath slot is placed directly behind hand_r in drawOrder so the fist
 *   overlaps the grip, while sword_r remains a locked socket on hand_r.
 *
 * DOM-free.
 */
import {
  RigSchema,
  type PartsSidecar,
  type RigAttachment,
  type RigBone,
  type RigConstraint,
  type RigDefinition,
  type RigSlot,
  type RigSocket,
  type SidecarPart,
} from './rigSchema.ts';

interface BoneSpec {
  name: string;
  parent: string | null;
  parentPart: string | null;
  jointKey: string | null;
  defaultLength: number;
}

const HUMANOID_BONE_SPECS: readonly BoneSpec[] = [
  { name: 'pelvis', parent: null, parentPart: null, jointKey: null, defaultLength: 40 },
  { name: 'torso', parent: 'pelvis', parentPart: 'pelvis', jointKey: 'waist', defaultLength: 145 },
  { name: 'neck', parent: 'torso', parentPart: 'torso', jointKey: 'neck', defaultLength: 14 },
  { name: 'head', parent: 'neck', parentPart: null, jointKey: null, defaultLength: 96 },
  { name: 'cape', parent: 'torso', parentPart: 'torso', jointKey: 'cape_anchor', defaultLength: 320 },
  { name: 'pauldron_l', parent: 'torso', parentPart: 'torso', jointKey: 'shoulder_l', defaultLength: 48 },
  { name: 'pauldron_r', parent: 'torso', parentPart: 'torso', jointKey: 'shoulder_r', defaultLength: 56 },
  { name: 'upper_arm_l', parent: 'torso', parentPart: 'torso', jointKey: 'shoulder_l', defaultLength: 94 },
  { name: 'forearm_l', parent: 'upper_arm_l', parentPart: 'upper_arm_l', jointKey: 'elbow_l', defaultLength: 99 },
  { name: 'hand_l', parent: 'forearm_l', parentPart: 'forearm_l', jointKey: 'wrist_l', defaultLength: 45 },
  { name: 'upper_arm_r', parent: 'torso', parentPart: 'torso', jointKey: 'shoulder_r', defaultLength: 95 },
  { name: 'forearm_r', parent: 'upper_arm_r', parentPart: 'upper_arm_r', jointKey: 'elbow_r', defaultLength: 100 },
  { name: 'hand_r', parent: 'forearm_r', parentPart: 'forearm_r', jointKey: 'wrist_r', defaultLength: 48 },
  { name: 'thigh_l', parent: 'pelvis', parentPart: 'pelvis', jointKey: 'hip_l', defaultLength: 118 },
  { name: 'shin_l', parent: 'thigh_l', parentPart: 'thigh_l', jointKey: 'knee_l', defaultLength: 132 },
  { name: 'foot_l', parent: 'shin_l', parentPart: 'shin_l', jointKey: 'ankle_l', defaultLength: 72 },
  { name: 'thigh_r', parent: 'pelvis', parentPart: 'pelvis', jointKey: 'hip_r', defaultLength: 119 },
  { name: 'shin_r', parent: 'thigh_r', parentPart: 'thigh_r', jointKey: 'knee_r', defaultLength: 134 },
  { name: 'foot_r', parent: 'shin_r', parentPart: 'shin_r', jointKey: 'ankle_r', defaultLength: 75 },
];

const PART_TO_BONE: Readonly<Record<string, string>> = {
  pelvis: 'pelvis',
  belt: 'pelvis',
  belt_back: 'pelvis',
  torso: 'torso',
  head: 'head',
  helmet: 'head',
  cape: 'cape',
  pauldron_l: 'pauldron_l',
  pauldron_r: 'pauldron_r',
  upper_arm_l: 'upper_arm_l',
  forearm_l: 'forearm_l',
  hand_l: 'hand_l',
  shield: 'hand_l',
  cleaver: 'hand_l',
  upper_arm_r: 'upper_arm_r',
  forearm_r: 'forearm_r',
  hand_r: 'hand_r',
  hand_r_front: 'hand_r',
  oath: 'hand_r',
  thigh_l: 'thigh_l',
  shin_l: 'shin_l',
  foot_l: 'foot_l',
  thigh_r: 'thigh_r',
  shin_r: 'shin_r',
  foot_r: 'foot_r',
};

function childJointOffset(
  parts: Readonly<Record<string, SidecarPart>>,
  parentPart: string | null,
  jointKey: string | null,
): { x: number; y: number } {
  if (!parentPart || !jointKey) return { x: 0, y: 0 };
  const part = parts[parentPart];
  const joint = part?.childJoints?.[jointKey];
  if (!joint) return { x: 0, y: 0 };
  return { x: joint.offsetFromPivotYUp.x, y: joint.offsetFromPivotYUp.y };
}

function computeBoneLength(parts: Readonly<Record<string, SidecarPart>>, spec: BoneSpec): number {
  const part = parts[spec.name];
  if (!part) return spec.defaultLength;
  const joints = Object.values(part.childJoints);
  if (joints.length === 1) {
    const o = joints[0].offsetFromPivotYUp;
    const dist = Math.hypot(o.x, o.y);
    if (dist > 0) return Math.round(dist * 100) / 100;
  }
  return spec.defaultLength;
}

export function buildRigFromParts(
  sidecar: PartsSidecar,
  existing?: RigDefinition,
): RigDefinition {
  const bones: RigBone[] = [];
  const boneSet = new Set<string>();

  for (const spec of HUMANOID_BONE_SPECS) {
    const offset = childJointOffset(sidecar.parts, spec.parentPart, spec.jointKey);
    bones.push({
      name: spec.name,
      parent: spec.parent,
      x: offset.x,
      y: offset.y,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      length: computeBoneLength(sidecar.parts, spec),
      inheritRotation: 1,
    });
    boneSet.add(spec.name);
  }

  // Extract sockets from any part that declares them.
  const sockets: Record<string, RigSocket> = {};
  for (const [partKey, part] of Object.entries(sidecar.parts)) {
    if (!part.sockets) continue;
    const boneName = PART_TO_BONE[partKey] ?? (boneSet.has(partKey) ? partKey : 'pelvis');
    for (const [socketName, s] of Object.entries(part.sockets)) {
      const rot = s.bladeAngleDeg ?? s.angleDeg ?? 0;
      const isSword = socketName === 'sword_r';
      const defaultPart = isSword
        ? (sidecar.parts.oath?.partTag ?? 'oath')
        : socketName === 'prop_l'
          ? sidecar.parts.cleaver?.partTag
          : undefined;
      sockets[socketName] = {
        bone: boneName,
        x: s.offsetFromPivotYUp.x,
        y: s.offsetFromPivotYUp.y,
        rotation: rot,
        locked: isSword,
        ...(defaultPart ? { part: defaultPart } : {}),
      };
    }
  }

  // Ensure standard sword_r socket exists and is locked even if sidecar omitted it.
  if (!sockets.sword_r && boneSet.has('hand_r')) {
    sockets.sword_r = {
      bone: 'hand_r',
      x: 0,
      y: -32,
      rotation: 0,
      locked: true,
      part: sidecar.parts.oath?.partTag ?? 'oath',
    };
  }

  // Build slots from drawOrder, ensuring oath sits directly behind hand_r.
  const rawOrder = [...sidecar.drawOrder];
  const oathIdx = rawOrder.indexOf('oath');
  const handRIdx = rawOrder.indexOf('hand_r');
  if (oathIdx >= 0 && handRIdx >= 0 && oathIdx !== handRIdx - 1) {
    rawOrder.splice(oathIdx, 1);
    const newHandIdx = rawOrder.indexOf('hand_r');
    rawOrder.splice(newHandIdx, 0, 'oath');
  }

  const cleaverIdx = rawOrder.indexOf('cleaver');
  const handLIdx = rawOrder.indexOf('hand_l');
  if (cleaverIdx >= 0 && handLIdx >= 0 && cleaverIdx !== handLIdx - 1) {
    rawOrder.splice(cleaverIdx, 1);
    rawOrder.splice(rawOrder.indexOf('hand_l'), 0, 'cleaver');
  }

  // The rear rim of the belt sits in front of the pelvis and behind the torso.
  if (sidecar.parts.belt_back) {
    const backIdx = rawOrder.indexOf('belt_back');
    if (backIdx >= 0) rawOrder.splice(backIdx, 1);
    const pelvisIdx = rawOrder.indexOf('pelvis');
    const torsoIdx = rawOrder.indexOf('torso');
    if (
      backIdx >= 0 &&
      (pelvisIdx < 0 || backIdx > pelvisIdx) &&
      (torsoIdx < 0 || backIdx <= torsoIdx)
    ) {
      rawOrder.splice(backIdx, 0, 'belt_back');
    } else if (torsoIdx >= 0) {
      rawOrder.splice(torsoIdx, 0, 'belt_back');
    } else if (pelvisIdx >= 0) {
      rawOrder.splice(pelvisIdx + 1, 0, 'belt_back');
    } else {
      rawOrder.unshift('belt_back');
    }
  }

  const slots: RigSlot[] = [];
  const attachments: Record<string, Record<string, RigAttachment>> = {};
  const addedSlots = new Set<string>();

  for (const slotName of rawOrder) {
    if (addedSlots.has(slotName)) continue;
    addedSlots.add(slotName);
    const part = sidecar.parts[slotName];
    const boneName = PART_TO_BONE[slotName] ?? (boneSet.has(slotName) ? slotName : 'pelvis');
    if (part) {
      let offX = 0;
      let offY = 0;
      let offRot = 0;
      if (slotName === 'oath' && sockets.sword_r) {
        offX = sockets.sword_r.x;
        offY = sockets.sword_r.y;
        offRot = sockets.sword_r.rotation;
      } else if (slotName === 'cleaver' && sockets.prop_l) {
        offX = sockets.prop_l.x;
        offY = sockets.prop_l.y;
        offRot = sockets.prop_l.rotation;
      }
      slots.push({
        name: slotName,
        bone: boneName,
        attachment: 'default',
        blendMode: 'normal',
      });
      attachments[slotName] = {
        default: {
          part: part.partTag,
          x: offX,
          y: offY,
          rotation: offRot,
          scaleX: 1,
          scaleY: 1,
          pivotX: part.pivotPx.x,
          pivotY: part.pivotPx.y,
        },
      };
    } else {
      slots.push({
        name: slotName,
        bone: boneName,
        attachment: null,
        blendMode: 'normal',
      });
      attachments[slotName] = {};
    }

    // Insert optional hand_r_front slot right after hand_r for front-finger overlaps.
    if (slotName === 'hand_r' && !addedSlots.has('hand_r_front')) {
      addedSlots.add('hand_r_front');
      slots.push({
        name: 'hand_r_front',
        bone: 'hand_r',
        attachment: null,
        blendMode: 'normal',
      });
      attachments.hand_r_front = {};
    }
  }

  // Optional kit slots (bare-headed warrior has no helmet part yet; shield is optional).
  const optionalKit: Array<{ slot: string; bone: string; after?: string }> = [
    { slot: 'helmet', bone: 'head', after: 'head' },
    { slot: 'shield', bone: 'hand_l', after: 'hand_l' },
  ];
  for (const kit of optionalKit) {
    if (addedSlots.has(kit.slot)) continue;
    addedSlots.add(kit.slot);
    const entry: RigSlot = { name: kit.slot, bone: kit.bone, attachment: null, blendMode: 'normal' };
    const afterIdx = kit.after ? slots.findIndex((s) => s.name === kit.after) : -1;
    if (afterIdx >= 0) {
      slots.splice(afterIdx + 1, 0, entry);
    } else {
      slots.push(entry);
    }
    attachments[kit.slot] = {};
  }

  // Pauldron rotation constraints: pauldron_r follows 60% of upper_arm_r so spikes clear the head
  // on 150-degree overhead swings; pauldron_l inherits 0 from upper_arm_l so its strap tail stays on the chest.
  const constraints: RigConstraint[] = [
    { kind: 'copyRotation', bone: 'pauldron_r', target: 'upper_arm_r', mix: 0.55, offset: 0 },
  ];

  // Keep constraint tuning saved on an existing rig.
  if (existing) {
    for (let i = 0; i < constraints.length; i++) {
      const constraint = constraints[i];
      const previous = existing.constraints.find(
        (c) =>
          c.kind === 'copyRotation' &&
          constraint.kind === 'copyRotation' &&
          c.bone === constraint.bone &&
          c.target === constraint.target,
      );
      if (previous) constraints[i] = { ...previous };
    }
  }

  // Default skins for generated hosts and the ?spike=rig skin swap demo.
  const skins: RigDefinition['skins'] = existing?.skins
    ? { ...existing.skins }
    : {
        default: {
          pauldron_l: attachments.pauldron_l?.default ? 'default' : null,
          pauldron_r: attachments.pauldron_r?.default ? 'default' : null,
          cape: attachments.cape?.default ? 'default' : null,
          belt: attachments.belt?.default ? 'default' : null,
          helmet: null,
          shield: null,
        },
        unarmored: {
          pauldron_l: null,
          pauldron_r: null,
          cape: null,
          belt: attachments.belt?.default ? 'default' : null,
          helmet: null,
          shield: null,
        },
        cloak_only: {
          pauldron_l: null,
          pauldron_r: null,
          cape: attachments.cape?.default ? 'default' : null,
          belt: null,
          helmet: null,
          shield: null,
        },
      };

  if (addedSlots.has('belt_back')) {
    for (const [skinName, skin] of Object.entries(skins)) {
      if (skin.belt === null) {
        skins[skinName] = { ...skin, belt_back: null };
      } else if (skin.belt !== undefined && skin.belt_back === undefined) {
        // Restore the rear rim when switching back from a skin that hid the belt.
        skins[skinName] = {
          ...skin,
          belt_back: attachments.belt_back?.default ? 'default' : null,
        };
      }
    }
  }

  return RigSchema.parse({
    schemaVersion: 1,
    id: sidecar.characterId,
    pixelsPerUnit: sidecar.pixelsPerUnit ?? 1,
    ...(sidecar.atlasId ? { atlasId: sidecar.atlasId } : {}),
    bones,
    constraints,
    slots,
    attachments,
    skins,
    sockets,
  });
}
