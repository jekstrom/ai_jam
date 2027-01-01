import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { StylePresetSchema, type StylePreset } from '../../src/assets/schemas.ts';
import {
  AssetManifestSchema,
  ProvenanceEntrySchema,
  type AssetManifest,
  type AssetManifestEntry,
  type ProvenanceEntry,
} from '../../src/content/schemas.ts';
import { ToolExecutionError } from '../core/types.ts';
import { AiProviderSchema, ProviderRouteFields, validateProviderMap } from '../llm/routing.ts';
import { AssetClassSchema } from '../../src/assets/schemas.ts';

export function sha256Buffer(buf: Uint8Array | Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

export function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function sha256File(absPath: string): string {
  return sha256Buffer(readFileSync(absPath));
}

export function toPosixRelPath(repoRoot: string, absPath: string): string {
  return relative(repoRoot, absPath).replace(/\\/g, '/');
}

export function resolveInsideRepo(repoRoot: string, relOrAbs: string): string {
  const abs = resolve(repoRoot, relOrAbs);
  const rel = relative(repoRoot, abs);
  if (rel.startsWith('..') || rel.includes('/../')) {
    throw new ToolExecutionError('INVALID_INPUT', `Path "${relOrAbs}" escapes repository root`);
  }
  return abs;
}

export function getManifestPath(contentDir: string): string {
  return join(contentDir, 'assets', 'manifest.json');
}

export function readAssetManifest(contentDir: string): AssetManifest {
  const path = getManifestPath(contentDir);
  if (!existsSync(path)) {
    return { schemaVersion: 1, assets: [] };
  }
  const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  const parsed = AssetManifestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ToolExecutionError('VALIDATION_FAILED', `Invalid asset manifest at ${path}`, {
      details: { issues: parsed.error.issues },
    });
  }
  return parsed.data;
}

export function writeAssetManifest(contentDir: string, manifest: AssetManifest): string {
  const parsed = AssetManifestSchema.parse(manifest);
  const path = getManifestPath(contentDir);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
  return path;
}

/** Reference assets stored under docs/ are not shipped as game files, so boot skips them by default. */
export function isReferenceAssetPath(repoPath: string): boolean {
  const normalized = repoPath.replaceAll('\\', '/');
  return normalized.startsWith('./') ? normalized.slice(2).startsWith('docs/') : normalized.startsWith('docs/');
}

export function resolvePromotePreload(
  input: boolean | undefined,
  previous: AssetManifestEntry | undefined,
  targetPath: string,
): boolean | undefined {
  if (input !== undefined) return input;
  if (previous?.preload !== undefined) return previous.preload;
  return isReferenceAssetPath(targetPath) ? false : undefined;
}

export function upsertAssetManifestEntry(
  manifest: AssetManifest,
  entry: AssetManifestEntry,
  overwrite: boolean,
): { manifest: AssetManifest; action: 'created' | 'updated' } {
  const idx = manifest.assets.findIndex((a) => a.id === entry.id);
  if (idx >= 0 && !overwrite) {
    throw new ToolExecutionError(
      'ALREADY_EXISTS',
      `Asset "${entry.id}" already exists in manifest. Pass overwrite: true to replace it.`,
      { path: 'id' },
    );
  }
  const nextAssets = [...manifest.assets];
  if (idx >= 0) {
    nextAssets[idx] = entry;
    return { manifest: { ...manifest, assets: nextAssets }, action: 'updated' };
  }
  nextAssets.push(entry);
  nextAssets.sort((a, b) => a.id.localeCompare(b.id));
  return { manifest: { ...manifest, assets: nextAssets }, action: 'created' };
}

export function provenanceSidecarPath(assetAbsPath: string): string {
  return `${assetAbsPath}.provenance.json`;
}

export function writeProvenanceSidecar(assetAbsPath: string, entry: ProvenanceEntry): string {
  const validated = ProvenanceEntrySchema.parse(entry);
  const sidecar = provenanceSidecarPath(assetAbsPath);
  mkdirSync(dirname(sidecar), { recursive: true });
  writeFileSync(sidecar, JSON.stringify(validated, null, 2) + '\n', 'utf8');
  return sidecar;
}

export function readProvenanceSidecar(assetAbsPath: string): ProvenanceEntry | null {
  const sidecar = provenanceSidecarPath(assetAbsPath);
  if (!existsSync(sidecar)) return null;
  const raw = JSON.parse(readFileSync(sidecar, 'utf8')) as unknown;
  const parsed = ProvenanceEntrySchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Name the tool, provider and exact model for an AI disclosure row. */
export function provenanceLogLabel(p: Pick<ProvenanceEntry, 'tool' | 'provider' | 'model' | 'driverModel' | 'imageModel'>): string {
  const modelLabel = p.driverModel && p.imageModel ? `${p.driverModel} -> ${p.imageModel}` : p.model;
  if (p.provider) {
    const names = { gemini: 'Gemini', openai: 'OpenAI', elevenlabs: 'ElevenLabs' } as const;
    return `${names[p.provider]}${modelLabel ? ` (${modelLabel})` : ''} via ${p.tool}`;
  }
  return `${p.tool}${modelLabel ? ` (${modelLabel})` : ''}`;
}

export function formatAiLogRow(params: {
  date?: string;
  discipline: 'art' | 'audio' | 'design' | 'code' | 'writing' | 'video' | 'other';
  toolAndModel: string;
  purpose: string;
  review: string;
}): string {
  const date = params.date ?? new Date().toISOString().slice(0, 10);
  const clean = (s: string) => s.replace(/\|/g, '/').replace(/\r?\n/g, ' ').trim();
  return `| ${clean(date)} | ${clean(params.discipline)} | ${clean(params.toolAndModel)} | ${clean(params.purpose)} | ${clean(params.review)} |`;
}

export function appendAiLogRow(repoRoot: string, row: string): { path: string; appended: boolean } {
  const logPath = join(repoRoot, 'docs', 'AI_LOG.md');
  if (!existsSync(logPath)) {
    mkdirSync(dirname(logPath), { recursive: true });
    const header = [
      '# AI tool disclosure log',
      '',
      'Record every AI tool used, per discipline, for the jam\'s disclosure requirement.',
      '',
      '| Date | Discipline (design / code / art / audio / writing / video / other) | Tool and model | What it was used for | Human edits / review |',
      '| --- | --- | --- | --- | --- |',
      row,
      '',
    ].join('\n');
    writeFileSync(logPath, header, 'utf8');
    return { path: logPath, appended: true };
  }
  const existing = readFileSync(logPath, 'utf8');
  if (existing.includes(row)) {
    return { path: logPath, appended: false };
  }
  const next = existing.trimEnd() + '\n' + row + '\n';
  writeFileSync(logPath, next, 'utf8');
  return { path: logPath, appended: true };
}

export function getPresetsDir(contentDir: string): string {
  return join(contentDir, 'assets', 'presets');
}

export function listPresetFiles(contentDir: string): string[] {
  const dir = getPresetsDir(contentDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => join(dir, f));
}

export function loadPresetById(contentDir: string, presetId: string): { preset: StylePreset; path: string } {
  const path = join(getPresetsDir(contentDir), `${presetId}.json`);
  if (!existsSync(path)) {
    throw new ToolExecutionError('NOT_FOUND', `Style preset "${presetId}" not found at ${path}`, {
      path: 'presetId',
    });
  }
  const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  const parsed = StylePresetSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ToolExecutionError('VALIDATION_FAILED', `Style preset "${presetId}" failed schema validation`, {
      path: 'presetId',
      details: { issues: parsed.error.issues },
    });
  }
  return { preset: parsed.data, path };
}

export interface PresetValidationReport {
  id: string | null;
  path: string;
  valid: boolean;
  issues: Array<{ path: string; message: string; severity: 'error' | 'warning' }>;
  slots: string[];
}

export function extractTemplateSlots(template: string): string[] {
  const slots = new Set<string>();
  const re = /\{([a-z][a-z0-9_]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(template)) !== null) {
    slots.add(match[1]);
  }
  return [...slots].sort();
}

export function validatePresetFile(repoRoot: string, absPath: string): PresetValidationReport {
  const relPath = toPosixRelPath(repoRoot, absPath);
  const issues: Array<{ path: string; message: string; severity: 'error' | 'warning' }> = [];
  if (!existsSync(absPath)) {
    return {
      id: null,
      path: relPath,
      valid: false,
      issues: [{ path: 'path', message: `Preset file not found: ${relPath}`, severity: 'error' }],
      slots: [],
    };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(absPath, 'utf8'));
  } catch (err) {
    return {
      id: null,
      path: relPath,
      valid: false,
      issues: [
        {
          path: '$',
          message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
          severity: 'error',
        },
      ],
      slots: [],
    };
  }

  const parsed = StylePresetSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      issues.push({
        path: issue.path.join('.') || '$',
        message: issue.message,
        severity: 'error',
      });
    }
    return { id: null, path: relPath, valid: false, issues, slots: [] };
  }

  const preset = parsed.data;
  const templateSlots = extractTemplateSlots(preset.promptTemplate);

  // Check duplicate colors in palette
  const seenColors = new Set<string>();
  for (const c of preset.palette) {
    const up = c.toUpperCase();
    if (seenColors.has(up)) {
      issues.push({
        path: 'palette',
        message: `Duplicate palette color "${c}"`,
        severity: 'warning',
      });
    }
    seenColors.add(up);
  }

  // Check requiredSlots exist in promptTemplate
  for (const slot of preset.requiredSlots) {
    if (!templateSlots.includes(slot)) {
      issues.push({
        path: 'requiredSlots',
        message: `Required slot "{${slot}}" is not referenced in promptTemplate`,
        severity: 'error',
      });
    }
  }

  // Check targetResolutions grid alignment
  for (const [cls, res] of Object.entries(preset.targetResolutions)) {
    if (!res) continue;
    if (res.width % preset.gridSize !== 0 || res.height % preset.gridSize !== 0) {
      issues.push({
        path: `targetResolutions.${cls}`,
        message: `Resolution ${res.width}x${res.height} is not a multiple of gridSize ${preset.gridSize}`,
        severity: 'warning',
      });
    }
  }

  // Check reference images exist on disk
  for (const ref of preset.referenceImages) {
    const refAbs = resolve(repoRoot, ref);
    if (!existsSync(refAbs)) {
      issues.push({
        path: 'referenceImages',
        message: `Reference image not found on disk: ${ref}`,
        severity: 'error',
      });
    }
  }

  // Check seed policy consistency
  if (preset.seedPolicy.mode === 'fixed' && preset.seedPolicy.defaultSeed === undefined) {
    issues.push({
      path: 'seedPolicy.defaultSeed',
      message: 'seedPolicy.mode is "fixed" but defaultSeed is not set',
      severity: 'error',
    });
  }

  const hasError = issues.some((i) => i.severity === 'error');
  return {
    id: preset.id,
    path: relPath,
    valid: !hasError,
    issues,
    slots: templateSlots,
  };
}

export const ImageSizeSchema = z.union([
  z.literal('auto'),
  z.string().regex(/^[1-9][0-9]*x[1-9][0-9]*$/, 'size must be WIDTHxHEIGHT or auto'),
]);
export const ImageQualitySchema = z.enum(['low', 'medium', 'high', 'xhigh', 'max', 'auto']);
export const ImageBackgroundSchema = z.enum(['transparent', 'opaque', 'auto']);

const ImageCapabilitiesSchema = z.strictObject({
  provider: AiProviderSchema,
  api: z.enum(['images', 'responses']).default('images'),
  imageModel: z.string().min(1).optional(),
  transparentBackground: z.boolean(),
  customSizes: z.boolean(),
  extraQuality: z.boolean(),
});

const ImageProviderConfigSchema = z.strictObject({
  ...ProviderRouteFields,
  models: z.record(z.string(), ImageCapabilitiesSchema).optional(),
  sizes: z
    .strictObject({
      square: ImageSizeSchema,
      landscape: ImageSizeSchema,
      portrait: ImageSizeSchema,
    })
    .optional(),
  quality: z.partialRecord(AssetClassSchema, ImageQualitySchema).optional(),
});
export type ImageProviderConfig = z.infer<typeof ImageProviderConfigSchema>;

export const AssetsModelsConfigSchema = z.strictObject({
  _comment: z.string().optional(),
  image: ImageProviderConfigSchema,
  alternateProviders: z
    .strictObject({
      gemini: ImageProviderConfigSchema.optional(),
      openai: ImageProviderConfigSchema.optional(),
    })
    .optional(),
  audio: z.strictObject({
    provider: z.enum(['elevenlabs']),
    baseUrl: z.string().url().default('https://api.elevenlabs.io'),
    sfxEndpoint: z.string().min(1).default('/v1/sound-generation'),
    musicEndpoint: z.string().min(1).default('/v1/music'),
    defaultOutputFormat: z.string().min(1).default('mp3_44100_128'),
  }),
}).superRefine((cfg, ctx) => {
  validateProviderMap(cfg.image, cfg.alternateProviders, ctx, 'image');
});

export type AssetsModelsConfig = z.infer<typeof AssetsModelsConfigSchema>;

/** Model config shipped with the toolchain itself, used when the workspace root has no copy. */
const TOOLCHAIN_MODELS_PATH = fileURLToPath(new URL('./models.json', import.meta.url));

export function loadAssetsModelsConfig(repoRoot: string): AssetsModelsConfig {
  const cfgPath = existsSync(join(repoRoot, 'tools', 'assets', 'models.json'))
    ? join(repoRoot, 'tools', 'assets', 'models.json')
    : TOOLCHAIN_MODELS_PATH;
  if (!existsSync(cfgPath)) {
    throw new ToolExecutionError('NOT_FOUND', `Asset model config missing at ${cfgPath}`);
  }
  const raw = JSON.parse(readFileSync(cfgPath, 'utf8')) as unknown;
  const parsed = AssetsModelsConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ToolExecutionError('VALIDATION_FAILED', 'Invalid tools/assets/models.json', {
      details: { issues: parsed.error.issues },
    });
  }
  return parsed.data;
}
