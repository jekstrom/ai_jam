import { z } from 'zod';

const identifier = z.string().min(1).max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, digits and single hyphens');

export const ReleaseConfigSchema = z.strictObject({
  $schema: z.string().optional(),
  schemaVersion: z.literal(1),
  itchUser: identifier,
  gameSlug: identifier.nullable(),
  channel: identifier,
  uploadPolicy: z.strictObject({
    mode: z.literal('single-upload'),
    maxUploads: z.literal(1),
    allowReplaceSameChannel: z.boolean(),
  }),
  viewport: z.strictObject({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),
});
export type ReleaseConfig = z.infer<typeof ReleaseConfigSchema>;

export const ReleaseEntrySchema = z.strictObject({
  timestamp: z.iso.datetime(),
  status: z.enum(['dry-run', 'prepared', 'uploaded', 'failed', 'refused']),
  zip: z.string(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  sizeBytes: z.number().int().nonnegative(),
  version: z.string().min(1),
  commit: z.string().nullable(),
  target: z.string().nullable(),
  action: z.enum(['create', 'replace', 'refused']).nullable(),
  message: z.string().nullable(),
});
export type ReleaseEntry = z.infer<typeof ReleaseEntrySchema>;

export const ReleaseLogSchema = z.strictObject({
  schemaVersion: z.literal(1),
  entries: z.array(ReleaseEntrySchema),
});

const id = z.number().int().nonnegative();

export const ButlerBuildSchema = z.object({
  id: id,
  state: z.string().optional().default(''),
  version: z.number().optional().default(0),
  userVersion: z.string().optional().default(''),
});

export const ChannelSchema = z.strictObject({
  name: z.string(),
  uploadId: id.nullable(),
  head: z.strictObject({ id, state: z.string(), version: z.number(), userVersion: z.string() }).nullable(),
  pending: z.strictObject({ id, state: z.string(), version: z.number(), userVersion: z.string() }).nullable(),
});
export type Channel = z.infer<typeof ChannelSchema>;

export const UploadSchema = z.strictObject({
  id,
  filename: z.string(),
  channel: z.string(),
  sizeBytes: z.number().nonnegative(),
  type: z.string(),
});

export const GameSchema = z.strictObject({
  id,
  url: z.string(),
  type: z.string(),
  minPrice: z.number(),
  createdAt: z.string().nullable(),
  publishedAt: z.string().nullable(),
});

export const RemoteSchema = z.strictObject({
  game: GameSchema,
  channels: z.array(ChannelSchema),
  uploads: z.array(UploadSchema),
});
export type Remote = z.infer<typeof RemoteSchema>;

export const DecisionSchema = z.strictObject({
  action: z.enum(['create', 'replace', 'refused']),
  reasons: z.array(z.string()),
});
export type Decision = z.infer<typeof DecisionSchema>;
