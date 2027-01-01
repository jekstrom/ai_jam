import { z } from 'zod';
import { BigNumSchema, MAX_EXP10, fromNumber, toNumber, type BigNum } from '../game/core/bigNum.ts';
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
import { EnemySchema, HostClassSchema, HostPartSchema, RuneSchema, ShrineSchema } from './sliceSchemas.ts';
import { EnemyEffectsConfigSchema, EnemyEncounterDraftSchema } from './enemyEffectsSchema.ts';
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
import { UiPartsSchema } from '../ui/uiPartsSchema.ts';

export const SchemaVersionSchema = z.literal(CURRENT_SCHEMA_VERSION);

export const EffectSchema = z.strictObject({
  id: EffectIdSchema,
  trigger: TriggerBlockSchema,
  conditions: z.array(ConditionBlockSchema).default([]),
  actions: z.array(ActionBlockSchema).min(1),
});

export type EffectDefinition = z.infer<typeof EffectSchema>;

export const DEFAULT_DIE_FACES = 6;

export const DieFacesBigNumSchema = BigNumSchema.refine(
  (v) => {
    if (v.mantissa < 1 || v.mantissa >= 10 || v.exp10 < 0 || v.exp10 > MAX_EXP10) return false;
    // At 15 decimal places and above, BigNum values are approximate whole numbers.
    if (v.exp10 >= 15) return true;
    const fraction = String(v.mantissa).split('.')[1] ?? '';
    return fraction.length <= v.exp10;
  },
  { message: 'Die face count must be a canonical whole big number of at least 1' },
);

/** Uncapped die face count input: an integer >= 1 or a canonical BigNum >= 1. */
export const DieFacesSchema = z.union([
  z.number().int().min(1).finite(),
  DieFacesBigNumSchema,
]);

export type DieFaces = z.infer<typeof DieFacesSchema>;

/** Die face count as stored in content: always a big number. */
export const StoredDieFacesSchema = DieFacesSchema.transform(
  (v): BigNum => (typeof v === 'number' ? fromNumber(v) : { mantissa: v.mantissa, exp10: v.exp10 }),
).pipe(DieFacesBigNumSchema);

export const ContentKindSchema = z.enum(['item', 'entity', 'ability', 'modifier', 'room']);
export type ContentKind = z.infer<typeof ContentKindSchema>;

const BaseContentEntrySchema = z.strictObject({
  schemaVersion: SchemaVersionSchema,
  id: ContentIdSchema,
  kind: ContentKindSchema,
  name: z.string().min(1).max(80),
  tags: z.array(TagSchema).default([]),
  cost: z.number().min(0).finite().optional(),
  difficulty: z.number().min(0).finite().optional(),
  assetId: AssetIdSchema.optional(),
  faces: StoredDieFacesSchema.optional().describe('Die face count as a big number, at least 1. Entries tagged die default to 6.'),
  enemy: EnemySchema.optional(),
  hostClass: HostClassSchema.optional(),
  hostPart: HostPartSchema.optional(),
  shrine: ShrineSchema.optional(),
  rune: RuneSchema.optional(),
  narrativeText: z.string().min(1).max(280).optional(),
  stats: z.record(z.string().min(1).max(48), z.number().finite()).default({}),
  effects: z.array(EffectSchema).default([]),
  refs: z.array(ContentIdSchema).default([]),
});

interface MigratableDie {
  tags: readonly string[];
  faces?: BigNum;
  stats: Record<string, number>;
}

function migrateDie<T extends MigratableDie>(
  entry: T,
  forceDie: boolean,
  ctx: { addIssue: (issue: { code: 'custom'; message: string; path: PropertyKey[] }) => void },
): void {
  if (!forceDie && !entry.tags.some((tag) => tag === 'die')) return;
  const hasLegacy = Object.prototype.hasOwnProperty.call(entry.stats, 'faces');
  let faces = entry.faces;
  if (hasLegacy) {
    const legacy = StoredDieFacesSchema.safeParse(entry.stats.faces);
    if (!legacy.success) {
      ctx.addIssue({
        code: 'custom',
        message: 'Legacy stats.faces must be a whole number of at least 1',
        path: ['stats', 'faces'],
      });
      return;
    }
    if (faces && (faces.mantissa !== legacy.data.mantissa || faces.exp10 !== legacy.data.exp10)) {
      ctx.addIssue({
        code: 'custom',
        message: 'faces and legacy stats.faces specify different face counts',
        path: ['stats', 'faces'],
      });
      return;
    }
    faces = legacy.data;
  }
  faces ??= { mantissa: DEFAULT_DIE_FACES, exp10: 0 };
  entry.faces = faces;
  if (hasLegacy) {
    const stats = { ...entry.stats };
    delete stats.faces;
    // Old Memory Dice listed every face. A die rolls 1 through its face count,
    // so remove that list only when it contains exactly those values.
    const count = toNumber(faces);
    if (Number.isSafeInteger(count) && count <= 1000) {
      const keys = Object.keys(stats).filter((key) => /^face_[0-9]+$/.test(key));
      let standard = keys.length === count;
      for (let i = 1; standard && i <= count; i++) standard = stats['face_' + i] === i;
      if (standard) for (const key of keys) delete stats[key];
    }
    entry.stats = stats;
  }
}

export const ContentEntrySchema = BaseContentEntrySchema.superRefine((entry, ctx) => {
  migrateDie(entry, false, ctx);
});

export type ContentEntry = z.infer<typeof ContentEntrySchema>;

/** Content entry schema for dice, where faces defaults to 6 even without the die tag. */
export const DieContentSchema = BaseContentEntrySchema.superRefine((entry, ctx) => {
  migrateDie(entry, true, ctx);
});

/** Parsed die entry. DieContentSchema always fills in faces. */
export type DieContentEntry = Omit<ContentEntry, 'faces'> & { faces: BigNum };

/** Loads an old or current die entry and returns it in the current content format. */
export function migrateDieContent(raw: unknown): DieContentEntry {
  return DieContentSchema.parse(raw) as DieContentEntry;
}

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
  'die-content': DieContentSchema,
  enemy: EnemySchema,
  'enemy-effects': EnemyEffectsConfigSchema,
  'enemy-encounter': EnemyEncounterDraftSchema,
  'host-class': HostClassSchema,
  'host-part': HostPartSchema,
  shrine: ShrineSchema,
  rune: RuneSchema,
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
  'ui-parts': UiPartsSchema,
};
