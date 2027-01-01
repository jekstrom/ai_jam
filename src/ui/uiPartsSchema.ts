/**
 * Zod schema for public/assets/ui/ui.parts.json.
 *
 * Describes 9-slice frames, bar fill insets/axes, and button state frames
 * authored in public/assets/ui/ui_atlas.png/.json at 2x of the 960x540 stage.
 */
import { z } from 'zod';

export const SnakeCaseFrameNameSchema = z
  .string()
  .min(1)
  .max(96)
  .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/, 'Frame names must be snake_case');

export const NineSliceSchema = z.strictObject({
  left: z.number().int().min(0),
  top: z.number().int().min(0),
  right: z.number().int().min(0),
  bottom: z.number().int().min(0),
});

export type NineSlice = z.infer<typeof NineSliceSchema>;

export const BarFillInsetSchema = z.strictObject({
  l: z.number().int().min(0),
  t: z.number().int().min(0),
  r: z.number().int().min(0),
  b: z.number().int().min(0),
});

export type BarFillInset = z.infer<typeof BarFillInsetSchema>;

export const UiFillModeSchema = z.enum(['stretch', 'tile']);
export type UiFillMode = z.infer<typeof UiFillModeSchema>;

export const UiBarAxisSchema = z.enum(['x', 'y']);
export type UiBarAxis = z.infer<typeof UiBarAxisSchema>;

export const UiButtonStateSchema = z.enum(['idle', 'hover', 'pressed', 'disabled', 'focus']);
export type UiButtonState = z.infer<typeof UiButtonStateSchema>;

export const UiPartFrameSchema = z.strictObject({
  slice: NineSliceSchema,
  fill: UiFillModeSchema.default('stretch'),
  axis: UiBarAxisSchema.optional(),
  fillInset: BarFillInsetSchema.optional(),
  capFrame: SnakeCaseFrameNameSchema.optional(),
  ghostFrame: SnakeCaseFrameNameSchema.optional(),
});

export type UiPartFrame = z.infer<typeof UiPartFrameSchema>;

export const UiPartsSchema = z.strictObject({
  schemaVersion: z.literal(1),
  atlas: z.string().min(1).default('public/assets/ui/ui_atlas.json'),
  scale: z.number().positive().default(2),
  frames: z.record(SnakeCaseFrameNameSchema, UiPartFrameSchema),
});

export type UiPartsManifest = z.infer<typeof UiPartsSchema>;

export const BUTTON_STATE_SUFFIXES: Readonly<Record<UiButtonState, string>> = {
  idle: '_idle',
  hover: '_hover',
  pressed: '_pressed',
  disabled: '_disabled',
  focus: '_focus',
};

export function buttonStateFrameName(baseName: string, state: UiButtonState): string {
  return `${baseName}${BUTTON_STATE_SUFFIXES[state]}`;
}
