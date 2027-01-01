/**
 * Strict Zod schemas for 2D skeletal rigs and part-cutting sidecars.
 *
 * Coordinate system:
 * - Units are pixels at the painted resolution (scaled by 1 / pixelsPerUnit in world space).
 * - Rig space has +x to the right, +y up, and angles in degrees (counter-clockwise positive).
 * - Image pivots (pivotX, pivotY) are in image pixels from the top-left corner of the part PNG
 *   (y down, matching SpriteAtlasFrameSchema). When omitted on a rig attachment, the runtime
 *   falls back to the SpriteAtlas frame's normalized pivot (frame.pivotX * frame.w, frame.pivotY * frame.h).
 *
 * DOM-free.
 */
import { z } from 'zod';
import { AssetIdSchema, ContentIdSchema } from '../content/ids.ts';
import { CURRENT_SCHEMA_VERSION } from '../content/migrations.ts';

export const AnimSchemaVersionSchema = z.literal(CURRENT_SCHEMA_VERSION);

export const RigIdentifierSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9_]*$/, 'Identifier must match /^[a-z][a-z0-9_]*$/');

export type RigIdentifier = z.infer<typeof RigIdentifierSchema>;

/**
 * Atlas part tag: either "<characterId>/<partName>" (e.g. "warrior/forearm_r")
 * or a standalone shared part tag (e.g. "oath").
 */
export const PartTagSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(
    /^[a-z][a-z0-9_]*(\/[a-z][a-z0-9_]*)?$/,
    'Part tag must be "<characterId>/<partName>" or "<partName>" in snake_case',
  );

export type PartTag = z.infer<typeof PartTagSchema>;

export const RigBoneSchema = z.strictObject({
  name: RigIdentifierSchema,
  parent: RigIdentifierSchema.nullable().optional(),
  /** Pivot position relative to parent bone, in rig pixels (+x right, +y up). */
  x: z.number().finite().default(0),
  y: z.number().finite().default(0),
  /** Rest rotation relative to parent bone, in degrees (CCW positive). */
  rotation: z.number().finite().default(0),
  scaleX: z.number().finite().default(1),
  scaleY: z.number().finite().default(1),
  /** Visual bone length in pixels. */
  length: z.number().min(0).finite().default(0),
  /** Fraction of parent world rotation inherited by this bone (0..1, default 1). */
  inheritRotation: z.number().min(0).max(1).finite().default(1),
});

export type RigBone = z.infer<typeof RigBoneSchema>;

export const CopyRotationConstraintSchema = z.strictObject({
  kind: z.literal('copyRotation'),
  /** Bone whose local rotation receives a fraction of target's local rotation. */
  bone: RigIdentifierSchema,
  /** Target bone whose local animated rotation offset is copied. */
  target: RigIdentifierSchema,
  /** Blend factor in [0, 1] (e.g. 0.6 for pauldrons following upper_arm). */
  mix: z.number().min(0).max(1).finite(),
  /** Optional additive angle offset in degrees. */
  offset: z.number().finite().default(0),
});

export type CopyRotationConstraint = z.infer<typeof CopyRotationConstraintSchema>;

export const IkConstraintSchema = z.strictObject({
  kind: z.literal('ik'),
  /** Upper limb bone (e.g. thigh_r). */
  upper: RigIdentifierSchema,
  /** Lower limb bone (e.g. shin_r); parent must be upper. */
  lower: RigIdentifierSchema,
  /** Effector bone (e.g. foot_r) pulled toward target; parent must be lower. */
  effector: RigIdentifierSchema,
  /** Target bone (e.g. ik_foot_r) whose world position the effector tracks. */
  target: RigIdentifierSchema,
  /** Blend factor in [0, 1]. */
  mix: z.number().min(0).max(1).finite().default(1),
  /** Bend sign: +1 (CCW, knee forward for right-facing legs) or -1 (CW, elbow down-back). */
  bendDirection: z.union([z.literal(1), z.literal(-1)]).default(1),
  /** If true, aligns effector world rotation to target's world rotation (flat planted boot). */
  matchTargetRotation: z.boolean().default(false),
});

export type IkConstraint = z.infer<typeof IkConstraintSchema>;

export const PhysicsConstraintSchema = z.strictObject({
  kind: z.literal('physics'),
  /** Secondary bone driven by deterministic spring-damper physics (e.g. cape_0..3, hair_0..1). */
  bone: RigIdentifierSchema,
  /** Coupling strength to parent translational/angular acceleration. */
  inertia: z.number().min(0).max(5).finite().default(0.6),
  /** Restoring angular spring stiffness (1/s^2). */
  strength: z.number().min(0.1).max(300).finite().default(28),
  /** Angular velocity damping (1/s). */
  damping: z.number().min(0.1).max(40).finite().default(5.5),
  /** Downward gravity torque bias pulling toward -90 deg (rad/s^2). */
  gravity: z.number().min(-200).max(200).finite().default(14),
  /** Ambient wind sinusoidal torque amplitude (rad/s^2). */
  wind: z.number().min(-200).max(200).finite().default(0),
  /** Wind oscillation frequency in Hz. */
  windFrequencyHz: z.number().min(0).max(20).finite().default(0.9),
  /** Wind wave phase offset in radians (stagger along cloth/hair chains). */
  windPhase: z.number().finite().default(0),
  /** Maximum angular deflection from animated rest in degrees. */
  limitDeg: z.number().min(1).max(180).finite().default(45),
  /** Influence blend factor in [0, 1]. */
  mix: z.number().min(0).max(1).finite().default(1),
});

export type PhysicsConstraint = z.infer<typeof PhysicsConstraintSchema>;

export const RigConstraintSchema = z.discriminatedUnion('kind', [
  CopyRotationConstraintSchema,
  IkConstraintSchema,
  PhysicsConstraintSchema,
]);

export type RigConstraint = z.infer<typeof RigConstraintSchema>;

export const SlotBlendModeSchema = z.enum(['normal', 'additive']);
export type SlotBlendMode = z.infer<typeof SlotBlendModeSchema>;

export const RigSlotSchema = z.strictObject({
  name: RigIdentifierSchema,
  bone: RigIdentifierSchema,
  /** Default attachment key inside attachments[slot.name], or null for an empty slot. */
  attachment: RigIdentifierSchema.nullable().default(null),
  /** Render blend mode: 'normal' (alpha) or 'additive' (glowing slash/spell VFX). */
  blendMode: SlotBlendModeSchema.default('normal'),
});

export type RigSlot = z.infer<typeof RigSlotSchema>;

export const MeshVertexWeightSchema = z.strictObject({
  bone: RigIdentifierSchema,
  weight: z.number().min(0).max(1).finite(),
});

export type MeshVertexWeight = z.infer<typeof MeshVertexWeightSchema>;

/**
 * 2D Linear Blend Skinning (LBS) triangle mesh attached to a slot.
 * Vertices are specified in attachment-local rig pixels (+x right, +y up around attachment origin)
 * at bind/setup pose; UVs are normalized [0, 1] inside the attachment's atlas frame (top-left origin).
 */
export const RigMeshSchema = z.strictObject({
  /** Bind-pose attachment-local vertex coords [x0, y0, x1, y1, ...] in rig pixels (+y up). */
  vertices: z.array(z.number().finite()).min(6),
  /** Normalized frame UVs [u0, v0, u1, v1, ...] in [0, 1] inside the atlas frame. */
  uvs: z.array(z.number().min(0).max(1).finite()).min(6),
  /** Triangle vertex index triples [i0, i1, i2, ...]. */
  triangles: z.array(z.number().int().min(0)).min(3),
  /** Per-vertex bone influences (1..4 bones per vertex, weights summing to ~1.0). */
  weights: z.array(z.array(MeshVertexWeightSchema).min(1).max(4)).min(3),
});

export type RigMesh = z.infer<typeof RigMeshSchema>;

export const RigAttachmentSchema = z.strictObject({
  /** Atlas frame lookup tag, e.g. "warrior/forearm_r". */
  part: PartTagSchema,
  /** Offset from the slot's bone pivot in rig pixels (+x right, +y up). */
  x: z.number().finite().default(0),
  y: z.number().finite().default(0),
  /** Rotation offset in degrees (CCW positive). */
  rotation: z.number().finite().default(0),
  scaleX: z.number().finite().default(1),
  scaleY: z.number().finite().default(1),
  /** Optional pivot override in image pixels from top-left of the part frame (y down). */
  pivotX: z.number().finite().optional(),
  pivotY: z.number().finite().optional(),
  /** Optional weighted 2D triangle mesh for seamless organic limb/cloth/hair bending. */
  mesh: RigMeshSchema.optional(),
});

export type RigAttachment = z.infer<typeof RigAttachmentSchema>;

export const RigSocketSchema = z.strictObject({
  bone: RigIdentifierSchema,
  /** Grip point relative to the socket's bone pivot in rig pixels (+x right, +y up). */
  x: z.number().finite().default(0),
  y: z.number().finite().default(0),
  /** Angle offset in degrees (CCW positive). */
  rotation: z.number().finite().default(0),
  /** Locked sockets (such as sword_r) cannot be swapped at runtime. */
  locked: z.boolean().default(false),
  /** Default attached part tag (e.g. "oath" or "warrior/oath"). */
  part: PartTagSchema.optional(),
});

export type RigSocket = z.infer<typeof RigSocketSchema>;

/**
 * Named set of attachment swaps keyed by slot name.
 * A string selects attachments[slotName][attachmentName]; null hides the slot.
 */
export const RigSkinSchema = z.record(RigIdentifierSchema, RigIdentifierSchema.nullable());

export type RigSkin = z.infer<typeof RigSkinSchema>;

export const RigSchema = z.strictObject({
  schemaVersion: AnimSchemaVersionSchema,
  id: ContentIdSchema,
  pixelsPerUnit: z.number().positive().finite().default(1),
  atlasId: AssetIdSchema.optional(),
  bones: z.array(RigBoneSchema).min(1),
  /** Optional deterministic bone constraints (e.g. pauldrons copying 0.6 of upper_arm rotation). */
  constraints: z.array(RigConstraintSchema).default([]),
  /** Slots listed back to front (draw order). */
  slots: z.array(RigSlotSchema),
  /** Attachments keyed by slot name, then attachment name. */
  attachments: z.record(
    RigIdentifierSchema,
    z.record(RigIdentifierSchema, RigAttachmentSchema),
  ),
  /** Named skins for swapping kit parts (helmet, pauldron_l/r, cape, belt, shield). */
  skins: z.record(RigIdentifierSchema, RigSkinSchema).default({}),
  /** Attachment sockets (e.g. locked sword_r on hand_r for Oath, prop_l on hand_l). */
  sockets: z.record(RigIdentifierSchema, RigSocketSchema).default({}),
});

export type RigDefinition = z.infer<typeof RigSchema>;

/**
 * Part-cutting sidecar written by the Art Director (e.g. warrior.parts.json)
 * and consumed by rig.fromParts to build or update a RigDefinition.
 */
export const SidecarPointSchema = z.strictObject({
  x: z.number().finite(),
  y: z.number().finite(),
});

export type SidecarPoint = z.infer<typeof SidecarPointSchema>;

export const SidecarNormalizedPivotSchema = z.strictObject({
  pivotX: z.number().min(0).max(1).finite(),
  pivotY: z.number().min(0).max(1).finite(),
});

export const SidecarChildJointSchema = z.strictObject({
  /** Joint position in this part's image pixels (top-left origin, y down). */
  x: z.number().finite(),
  y: z.number().finite(),
  /** Offset from this part's pivot in painted pixels with y up. */
  offsetFromPivotYUp: SidecarPointSchema,
});

export type SidecarChildJoint = z.infer<typeof SidecarChildJointSchema>;

export const SidecarSocketDefSchema = z.strictObject({
  /** Grip point in this part's image pixels (top-left origin, y down). */
  x: z.number().finite(),
  y: z.number().finite(),
  /** Offset from this part's pivot in painted pixels with y up. */
  offsetFromPivotYUp: SidecarPointSchema,
  /** Angle in degrees for sword sockets (sword_r). */
  bladeAngleDeg: z.number().finite().optional(),
  /** Angle in degrees for general prop sockets (prop_l). */
  angleDeg: z.number().finite().optional(),
});

export type SidecarSocketDef = z.infer<typeof SidecarSocketDefSchema>;

export const SidecarPartSchema = z.strictObject({
  partTag: PartTagSchema,
  imagePath: z.string().min(1),
  width: z.number().int().min(1),
  height: z.number().int().min(1),
  /** Joint pivot in image pixels (top-left origin, y down). */
  pivotPx: SidecarPointSchema,
  pivotNormalized: SidecarNormalizedPivotSchema,
  childJoints: z.record(RigIdentifierSchema, SidecarChildJointSchema).default({}),
  sockets: z.record(RigIdentifierSchema, SidecarSocketDefSchema).optional(),
});

export type SidecarPart = z.infer<typeof SidecarPartSchema>;

export const PartsSidecarSchema = z.strictObject({
  schemaVersion: AnimSchemaVersionSchema,
  characterId: ContentIdSchema,
  bodyType: z.string().min(1).optional(),
  facing: z.string().min(1).optional(),
  units: z.string().min(1).optional(),
  rigSpaceConventions: z
    .strictObject({
      yAxis: z.string().min(1),
      angles: z.string().min(1),
      imagePixelOrigin: z.string().min(1),
      atlasPivotFields: z.string().min(1),
    })
    .optional(),
  atlasId: AssetIdSchema.optional(),
  pixelsPerUnit: z.number().positive().finite().default(1),
  /** Suggested draw order of slots, back to front. */
  drawOrder: z.array(RigIdentifierSchema).min(1),
  parts: z.record(RigIdentifierSchema, SidecarPartSchema),
});

export type PartsSidecar = z.infer<typeof PartsSidecarSchema>;

/** Standard humanoid hero bones agreed with the Art Director. */
export const STANDARD_HERO_BONES = [
  'pelvis',
  'torso',
  'neck',
  'head',
  'pauldron_l',
  'pauldron_r',
  'upper_arm_l',
  'forearm_l',
  'hand_l',
  'upper_arm_r',
  'forearm_r',
  'hand_r',
  'thigh_l',
  'shin_l',
  'foot_l',
  'thigh_r',
  'shin_r',
  'foot_r',
  'cape',
] as const;

/** Standard optional kit slots for generated hosts. */
export const STANDARD_KIT_SLOTS = [
  'helmet',
  'pauldron_l',
  'pauldron_r',
  'belt',
  'shield',
  'hand_r_front',
] as const;
