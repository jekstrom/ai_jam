import { z } from 'zod';
import {
  ActionBlockSchema,
  ConditionBlockSchema,
  TriggerBlockSchema,
} from './blocks.ts';
import {
  AssetIdSchema,
  ContentIdSchema,
  EffectIdSchema,
  TableIdSchema,
  TagSchema,
} from './ids.ts';
import { CURRENT_SCHEMA_VERSION } from './migrations.ts';
import {
  FloorSpecSchema,
  GeneratedFloorSchema,
  PopulatedFloorSchema,
  RoomChunkSchema,
} from '../level/schemas.ts';
import { SpriteAtlasSchema, StylePresetSchema } from '../assets/schemas.ts';
import { PartsSidecarSchema, RigSchema } from '../anim/rigSchema.ts';
import { ClipSchema } from '../anim/clipSchema.ts';
import { BakedDiceShapesSchema } from '../dice/bakedShapesSchema.ts';

export const SchemaVersionSchema = z.literal(CURRENT_SCHEMA_VERSION);

export const EffectSchema = z.strictObject({
  id: EffectIdSchema,
  trigger: TriggerBlockSchema,
  conditions: z.array(ConditionBlockSchema).default([]),
  actions: z.array(ActionBlockSchema).min(1),
});

export type EffectDefinition = z.infer<typeof EffectSchema>;

export const DEFAULT_DIE_FACES = 6;

export const DieFacesBigNumSchema = z
  .strictObject({
    mantissa: z.number().finite().min(1).lt(10),
    exp10: z.number().int().min(0).max(1_000_000_000_000),
  })
  .refine((v) => v.exp10 > 0 || v.mantissa >= 2, {
    message: 'Die face count must be at least 2',
    path: ['mantissa'],
  });

/** Uncapped die face count: either a positive integer >= 2 or a canonical BigNum >= 2. */
export const DieFacesSchema = z.union([
  z.number().int().min(2).finite(),
  DieFacesBigNumSchema,
]);

export type DieFaces = z.infer<typeof DieFacesSchema>;

export const ContentKindSchema = z.enum(['item', 'entity', 'ability', 'modifier', 'room']);
export type ContentKind = z.infer<typeof ContentKindSchema>;

export const ContentEntrySchema = z.strictObject({
  schemaVersion: SchemaVersionSchema,
  id: ContentIdSchema,
  kind: ContentKindSchema,
  name: z.string().min(1).max(80),
  tags: z.array(TagSchema).default([]),
  cost: z.number().min(0).finite().optional(),
  difficulty: z.number().min(0).finite().optional(),
  assetId: AssetIdSchema.optional(),
  faces: DieFacesSchema.optional().describe('Optional die face count (integer >= 2 or BigNum >= 2). Defaults to 6 for die entries.'),
  stats: z.record(z.string().min(1).max(48), z.number().finite()).default({}),
  effects: z.array(EffectSchema).default([]),
  refs: z.array(ContentIdSchema).default([]),
});

export type ContentEntry = z.infer<typeof ContentEntrySchema>;

/** Content entry schema for dice, where faces defaults to 6. */
export const DieContentSchema = ContentEntrySchema.extend({
  faces: DieFacesSchema.default(DEFAULT_DIE_FACES),
});

export type DieContentEntry = z.infer<typeof DieContentSchema>;

export const WeightedTableEntrySchema = z.strictObject({
  refId: ContentIdSchema,
  weight: z.number().positive().finite(),
  cost: z.number().min(0).finite().default(0),
  minTier: z.number().int().min(0).optional(),
  maxTier: z.number().int().min(0).optional(),
}).refine(
  (entry) => entry.minTier === undefined || entry.maxTier === undefined || entry.maxTier >= entry.minTier,
  { message: 'maxTier must be greater than or equal to minTier', path: ['maxTier'] },
);

export type WeightedTableEntry = z.infer<typeof WeightedTableEntrySchema>;

export const WeightedTableSchema = z.strictObject({
  schemaVersion: SchemaVersionSchema,
  id: TableIdSchema,
  tags: z.array(TagSchema).default([]),
  defaultBudget: z.number().min(0).finite().optional(),
  entries: z.array(WeightedTableEntrySchema).min(1),
});

export type WeightedTable = z.infer<typeof WeightedTableSchema>;

export const ProvenanceEntrySchema = z.strictObject({
  schemaVersion: SchemaVersionSchema,
  timestamp: z.string().min(1),
  tool: z.string().min(1),
  discipline: z.enum(['design', 'code', 'art', 'audio', 'writing', 'video', 'other']).default('other'),
  provider: z.enum(['gemini', 'openai', 'elevenlabs']).optional(),
  model: z.string().min(1).optional(),
  driverModel: z.string().min(1).optional(),
  imageModel: z.string().min(1).optional(),
  promptHash: z.string().min(1).optional(),
  seed: z.union([z.number().int(), z.string().min(1)]).optional(),
  inputs: z.array(z.string()).default([]),
  outputs: z.array(z.string()).default([]),
  notes: z.string().optional(),
});

export type ProvenanceEntry = z.infer<typeof ProvenanceEntrySchema>;

export const AssetKindSchema = z.enum(['image', 'audio', 'data']);

export const AssetManifestEntrySchema = z.strictObject({
  id: AssetIdSchema,
  kind: AssetKindSchema,
  path: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  tags: z.array(TagSchema).default([]),
  preload: z.boolean().optional().describe('False keeps a reference-only asset out of boot preloading. It can still be loaded by id on demand.'),
  provenance: ProvenanceEntrySchema.optional(),
});

export type AssetManifestEntry = z.infer<typeof AssetManifestEntrySchema>;

export const AssetManifestSchema = z.strictObject({
  schemaVersion: SchemaVersionSchema,
  assets: z.array(AssetManifestEntrySchema),
});

export type AssetManifest = z.infer<typeof AssetManifestSchema>;

export const ContentBundleSchema = z.strictObject({
  schemaVersion: SchemaVersionSchema,
  entries: z.array(ContentEntrySchema),
  tables: z.array(WeightedTableSchema),
  assetManifest: AssetManifestSchema,
});

export type ContentBundle = z.infer<typeof ContentBundleSchema>;

export const ToolErrorCodeSchema = z.enum([
  'INVALID_INPUT',
  'INVALID_OUTPUT',
  'TOOL_NOT_FOUND',
  'NOT_FOUND',
  'ALREADY_EXISTS',
  'VALIDATION_FAILED',
  'IO_ERROR',
  'SCHEMA_DRIFT',
  'MISSING_KEY',
  'INTERNAL_ERROR',
]);

export type ToolErrorCode = z.infer<typeof ToolErrorCodeSchema>;

export const ToolErrorSchema = z.strictObject({
  code: ToolErrorCodeSchema,
  message: z.string().min(1),
  path: z.string().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export type ToolError = z.infer<typeof ToolErrorSchema>;

export const EXPORTED_SCHEMAS: Readonly<Record<string, z.ZodType>> = {
  'content-entry': ContentEntrySchema,
  'effect-block': EffectSchema,
  'weighted-table': WeightedTableSchema,
  'asset-manifest': AssetManifestSchema,
  'content-bundle': ContentBundleSchema,
  provenance: ProvenanceEntrySchema,
  'tool-error': ToolErrorSchema,
  'room-chunk': RoomChunkSchema,
  'floor-spec': FloorSpecSchema,
  'generated-floor': GeneratedFloorSchema,
  'populated-floor': PopulatedFloorSchema,
  'style-preset': StylePresetSchema,
  'sprite-atlas': SpriteAtlasSchema,
  rig: RigSchema,
  'anim-clip': ClipSchema,
  'parts-sidecar': PartsSidecarSchema,
  'baked-dice-shapes': BakedDiceShapesSchema,
};
