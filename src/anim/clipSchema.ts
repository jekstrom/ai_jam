/**
 * Strict Zod schemas for 2D skeletal animation clips.
 *
 * Clip files live at content/anims/<rigId>/<clip>.anim.json.
 * Angles are in degrees, translations are in rig pixels (+y up), times are in seconds.
 *
 * DOM-free.
 */
import { z } from 'zod';
import { ContentIdSchema } from '../content/ids.ts';
import { EasingNameSchema } from '../systems/motion.ts';
import { AnimSchemaVersionSchema, RigIdentifierSchema } from './rigSchema.ts';

export const ClipEasingSchema = z.union([EasingNameSchema, z.literal('stepped')]);

export type ClipEasing = z.infer<typeof ClipEasingSchema>;

export const ScalarKeyframeSchema = z.strictObject({
  time: z.number().min(0).finite(),
  value: z.number().finite(),
  easing: ClipEasingSchema.default('linear'),
});

export type ScalarKeyframe = z.infer<typeof ScalarKeyframeSchema>;

export const Vec2KeyframeSchema = z.strictObject({
  time: z.number().min(0).finite(),
  x: z.number().finite(),
  y: z.number().finite(),
  easing: ClipEasingSchema.default('linear'),
});

export type Vec2Keyframe = z.infer<typeof Vec2KeyframeSchema>;

export const BoneTimelineSchema = z.strictObject({
  /** Rotation offsets in degrees relative to the bone's rest rotation. */
  rotate: z.array(ScalarKeyframeSchema).optional(),
  /** Translation offsets in rig pixels relative to the bone's rest x/y. */
  translate: z.array(Vec2KeyframeSchema).optional(),
  /** Scale multipliers relative to the bone's rest scaleX/scaleY. */
  scale: z.array(Vec2KeyframeSchema).optional(),
});

export type BoneTimeline = z.infer<typeof BoneTimelineSchema>;

export const DrawOrderKeyframeSchema = z.strictObject({
  time: z.number().min(0).finite(),
  /** Full list of slot names back-to-front active from this time onward. */
  order: z.array(RigIdentifierSchema).min(1),
});

export type DrawOrderKeyframe = z.infer<typeof DrawOrderKeyframeSchema>;

export const ClipEventSchema = z.strictObject({
  time: z.number().min(0).finite(),
  name: RigIdentifierSchema,
  /** Optional audio cue id (from SfxCueIdSchema or a planned cue id). */
  cueId: RigIdentifierSchema.optional(),
  /** Optional volume multiplier in [0, 1]. */
  volume: z.number().min(0).max(1).finite().optional(),
  /** Optional impact freeze-frame (hitstop) duration in seconds triggered when this event fires. */
  hitstop: z.number().min(0).max(0.5).finite().optional(),
  payload: z.record(z.string(), z.union([z.string(), z.number().finite(), z.boolean()])).optional(),
});

export type ClipEvent = z.infer<typeof ClipEventSchema>;

export const BreatheLayerSchema = z.strictObject({
  kind: z.literal('breathe'),
  bone: RigIdentifierSchema,
  frequencyHz: z.number().positive().finite(),
  amplitudeY: z.number().finite().default(0),
  amplitudeRotation: z.number().finite().default(0),
  amplitudeScaleY: z.number().finite().default(0),
  phase: z.number().finite().default(0),
});

export const ShakeLayerSchema = z.strictObject({
  kind: z.literal('shake'),
  bone: RigIdentifierSchema,
  frequencyHz: z.number().positive().finite(),
  amplitudeX: z.number().finite().default(0),
  amplitudeY: z.number().finite().default(0),
  amplitudeRotation: z.number().finite().default(0),
  /** Exponential decay rate (1/s); 0 means constant amplitude. */
  decay: z.number().min(0).finite().default(0),
  seed: z.number().int().default(1),
});

export const SwayLayerSchema = z.strictObject({
  kind: z.literal('sway'),
  bone: RigIdentifierSchema,
  frequencyHz: z.number().positive().finite(),
  amplitudeRotation: z.number().finite(),
  phase: z.number().finite().default(0),
});

export const ProceduralLayerSchema = z.discriminatedUnion('kind', [
  BreatheLayerSchema,
  ShakeLayerSchema,
  SwayLayerSchema,
]);

export type ProceduralLayer = z.infer<typeof ProceduralLayerSchema>;

/**
 * Optional per-socket world override track. Used for clips like "pickup" where Oath
 * starts on the floor in rig-root space and snaps into the sword_r socket on grab.
 */
export const SocketOverrideKeyframeSchema = z.strictObject({
  time: z.number().min(0).finite(),
  mode: z.enum(['socket', 'world']),
  x: z.number().finite().default(0),
  y: z.number().finite().default(0),
  rotation: z.number().finite().default(0),
  easing: ClipEasingSchema.default('linear'),
});

export type SocketOverrideKeyframe = z.infer<typeof SocketOverrideKeyframeSchema>;

/**
 * Mid-clip slot attachment swap keyframe (e.g., hand_open -> hand_grip, or toggling additive slash VFX).
 */
export const SlotAttachmentKeyframeSchema = z.strictObject({
  time: z.number().min(0).finite(),
  attachment: RigIdentifierSchema.nullable(),
});

export type SlotAttachmentKeyframe = z.infer<typeof SlotAttachmentKeyframeSchema>;

export const ClipSchema = z.strictObject({
  schemaVersion: AnimSchemaVersionSchema,
  id: ContentIdSchema,
  rigId: ContentIdSchema,
  duration: z.number().positive().finite(),
  loop: z.boolean().default(false),
  bones: z.record(RigIdentifierSchema, BoneTimelineSchema).default({}),
  /** Optional per-slot attachment swap timelines (null hides slot, string activates attachment). */
  slots: z.record(RigIdentifierSchema, z.array(SlotAttachmentKeyframeSchema)).default({}),
  drawOrder: z.array(DrawOrderKeyframeSchema).default([]),
  events: z.array(ClipEventSchema).default([]),
  proceduralLayers: z.array(ProceduralLayerSchema).default([]),
  socketOverrides: z.record(RigIdentifierSchema, z.array(SocketOverrideKeyframeSchema)).default({}),
});

export type ClipDefinition = z.infer<typeof ClipSchema>;
