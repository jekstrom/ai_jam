import { z } from 'zod';
import { AssetIdSchema } from '../content/ids.ts';
import { CURRENT_SCHEMA_VERSION } from '../content/migrations.ts';

export const AssetSchemaVersionSchema = z.literal(CURRENT_SCHEMA_VERSION);

export const HexColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Color must be a 6-digit hex string like #RRGGBB');

export type HexColor = z.infer<typeof HexColorSchema>;

/**
 * Supported asset classes.
 * Intentionally excludes frame-by-frame animation strips:
 * use "part" to generate separate rig/tween layers animated in code.
 */
export const AssetClassSchema = z.enum([
  'sprite',
  'part',
  'tile',
  'icon',
  'portrait',
  'background',
]);

export type AssetClass = z.infer<typeof AssetClassSchema>;

export const ResolutionSchema = z.strictObject({
  width: z.number().int().min(1).max(4096),
  height: z.number().int().min(1).max(4096),
});

export type Resolution = z.infer<typeof ResolutionSchema>;

export const TargetResolutionsSchema = z
  .strictObject({
    sprite: ResolutionSchema.optional(),
    part: ResolutionSchema.optional(),
    tile: ResolutionSchema.optional(),
    icon: ResolutionSchema.optional(),
    portrait: ResolutionSchema.optional(),
    background: ResolutionSchema.optional(),
  })
  .refine((r) => Object.values(r).some((v) => v !== undefined), {
    message: 'targetResolutions must specify at least one asset class',
  });

export type TargetResolutions = z.infer<typeof TargetResolutionsSchema>;

export const BackgroundModeSchema = z.enum([
  'transparent',
  'chroma_green',
  'chroma_magenta',
  'solid_white',
  'solid_black',
  'opaque',
]);

export type BackgroundMode = z.infer<typeof BackgroundModeSchema>;

export const DitherModeSchema = z.enum([
  'none',
  'bayer2x2',
  'bayer4x4',
  'floyd_steinberg',
]);

export type DitherMode = z.infer<typeof DitherModeSchema>;

export const PaletteModeSchema = z.enum(['indexed', 'painterly']);
export type PaletteMode = z.infer<typeof PaletteModeSchema>;

export const ResizeFilterSchema = z.enum(['nearest', 'bilinear', 'lanczos']);
export type ResizeFilter = z.infer<typeof ResizeFilterSchema>;

export const SeedPolicySchema = z.strictObject({
  mode: z.enum(['required', 'fixed', 'derived']),
  defaultSeed: z.number().int().optional(),
});

export type SeedPolicy = z.infer<typeof SeedPolicySchema>;

export const OutlinePresetSchema = z.strictObject({
  enabled: z.boolean().default(false),
  color: HexColorSchema.default('#000000'),
  thickness: z.number().int().min(1).max(4).default(1),
});

export type OutlinePreset = z.infer<typeof OutlinePresetSchema>;

export const StylePresetIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9_]*$/, 'Preset id must match /^[a-z][a-z0-9_]*$/');

export const StylePresetSchema = z.strictObject({
  schemaVersion: AssetSchemaVersionSchema,
  id: StylePresetIdSchema,
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional(),
  palette: z.array(HexColorSchema).min(2).max(256),
  /** 'indexed' enforces exact palette hexes; 'painterly' checks perceptual RGB distance to the palette. */
  paletteMode: PaletteModeSchema.default('indexed'),
  /** Maximum Euclidean RGB distance to the nearest palette swatch in painterly mode. */
  painterlyTolerance: z.number().min(1).max(255).default(85),
  gridSize: z.number().int().min(1).max(512),
  targetResolutions: TargetResolutionsSchema,
  referenceImages: z.array(z.string().min(1)).default([]),
  promptTemplate: z.string().min(1),
  requiredSlots: z
    .array(z.string().min(1).regex(/^[a-z][a-z0-9_]*$/))
    .default([]),
  negativeConstraints: z.array(z.string().min(1)).default([]),
  backgroundMode: BackgroundModeSchema,
  chromaKeyHex: HexColorSchema.optional(),
  seedPolicy: SeedPolicySchema,
  defaultOutline: OutlinePresetSchema.optional(),
  defaultDither: DitherModeSchema.default('none'),
  /** Image quality for providers that support it (OpenAI). */
  imageQuality: z.enum(['low', 'medium', 'high', 'xhigh', 'max', 'auto']).optional(),
});

export type StylePreset = z.infer<typeof StylePresetSchema>;

export const SpriteAtlasFrameSchema = z.strictObject({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  w: z.number().int().min(1),
  h: z.number().int().min(1),
  pivotX: z.number().min(0).max(1).default(0.5),
  pivotY: z.number().min(0).max(1).default(0.5),
  part: z.string().min(1).optional(),
});

export type SpriteAtlasFrame = z.infer<typeof SpriteAtlasFrameSchema>;

export const SpriteAtlasSchema = z.strictObject({
  schemaVersion: AssetSchemaVersionSchema,
  id: AssetIdSchema,
  image: z.string().min(1),
  width: z.number().int().min(1),
  height: z.number().int().min(1),
  padding: z.number().int().min(0).default(0),
  frames: z.record(z.string().min(1), SpriteAtlasFrameSchema),
});

export type SpriteAtlas = z.infer<typeof SpriteAtlasSchema>;
