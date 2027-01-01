import { z } from 'zod';

export const BootAssetsConfigSchema = z.strictObject({
  baseUrl: z.string().min(1).default('./'),
  concurrency: z.number().int().min(1).max(32).default(6),
  timeoutMs: z.number().int().positive().finite().default(15000),
});

export type BootAssetsConfig = z.infer<typeof BootAssetsConfigSchema>;
export const DEFAULT_BOOT_ASSETS_CONFIG: BootAssetsConfig = BootAssetsConfigSchema.parse({});

export const BootAssetsStatusSchema = z.strictObject({
  state: z.enum(['idle', 'loading', 'ready']),
  manifest: z.enum(['pending', 'loaded', 'failed']),
  manifestError: z.string().nullable(),
  total: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  progress: z.number().min(0).max(1),
  loaded: z.array(z.string()),
  failed: z.array(z.strictObject({ id: z.string(), message: z.string() })),
  skipped: z.array(z.string()),
});

export type BootAssetsStatus = z.infer<typeof BootAssetsStatusSchema>;
