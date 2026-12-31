import { z } from 'zod';

const IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]*$/;
const TAG_PATTERN = /^[a-z][a-z0-9_-]*$/;
const ASSET_ID_PATTERN = /^[a-z][a-z0-9_./-]*$/;

export const ContentIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(IDENTIFIER_PATTERN, 'ContentId must match /^[a-z][a-z0-9_]*$/')
  .brand<'ContentId'>();

export const EffectIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(IDENTIFIER_PATTERN, 'EffectId must match /^[a-z][a-z0-9_]*$/')
  .brand<'EffectId'>();

export const TableIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(IDENTIFIER_PATTERN, 'TableId must match /^[a-z][a-z0-9_]*$/')
  .brand<'TableId'>();

export const AssetIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(ASSET_ID_PATTERN, 'AssetId must match /^[a-z][a-z0-9_./-]*$/')
  .brand<'AssetId'>();

export const TagSchema = z
  .string()
  .min(1)
  .max(48)
  .regex(TAG_PATTERN, 'Tag must match /^[a-z][a-z0-9_-]*$/')
  .brand<'Tag'>();

export type ContentId = z.infer<typeof ContentIdSchema>;
export type EffectId = z.infer<typeof EffectIdSchema>;
export type TableId = z.infer<typeof TableIdSchema>;
export type AssetId = z.infer<typeof AssetIdSchema>;
export type Tag = z.infer<typeof TagSchema>;

export function asContentId(value: string): ContentId {
  return ContentIdSchema.parse(value);
}

export function asEffectId(value: string): EffectId {
  return EffectIdSchema.parse(value);
}

export function asTableId(value: string): TableId {
  return TableIdSchema.parse(value);
}

export function asAssetId(value: string): AssetId {
  return AssetIdSchema.parse(value);
}

export function asTag(value: string): Tag {
  return TagSchema.parse(value);
}
