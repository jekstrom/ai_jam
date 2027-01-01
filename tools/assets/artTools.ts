import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { z } from 'zod';
import {
  AssetClassSchema,
  DitherModeSchema,
  ResizeFilterSchema,
  HexColorSchema,
  SpriteAtlasSchema,
  type StylePreset,
} from '../../src/assets/schemas.ts';
import { AssetIdSchema, TagSchema } from '../../src/content/ids.ts';
import {
  AssetKindSchema,
  AssetManifestEntrySchema,
  ProvenanceEntrySchema,
  type AssetManifestEntry,
  type ProvenanceEntry,
} from '../../src/content/schemas.ts';
import { SeededRng } from '../../src/engine/rng.ts';
import { defineTool, ToolExecutionError, type ToolRegistry } from '../core/index.ts';
import { countsFromIssues, enforceFailOnInvalid, failOnInvalidField, validationResultFields } from '../core/validation.ts';
import { despillEdges } from './edgeDespill.ts';
import { applyShapeMask, ShapeMaskSchema } from './shapeMask.ts';
import {
  applyOutline,
  checkImageConsistency,
  extractLayerRegion,
  inferKeyColor,
  packSpriteAtlas,
  parseHexColor,
  quantizePalette,
  removeBackground,
  resizeImage,
  toHexColor,
} from './imageOps.ts';
import {
  appendAiLogRow,
  extractTemplateSlots,
  formatAiLogRow,
  provenanceLogLabel,  listPresetFiles,
  loadAssetsModelsConfig,
  ImageBackgroundSchema,
  ImageQualitySchema,
  ImageSizeSchema,
  loadPresetById,
  type ImageProviderConfig,
  readAssetManifest,
  readProvenanceSidecar,
  resolveInsideRepo,
  sha256Buffer,
  sha256File,
  sha256Text,
  toPosixRelPath,
  upsertAssetManifestEntry,
  resolvePromotePreload,
  validatePresetFile,
  writeAssetManifest,
  writeProvenanceSidecar,
} from './manifestOps.ts';
import { decodePng, readImageFile, writePngFile } from './png.ts';
import { getImageProvider, loadReferenceImage } from './providers.ts';
import { buildOpenAiImageRequest, previewRequest, validateOpenAiSize, type OpenAiImagePlan } from './openaiImage.ts';
import {
  AiProviderSchema,
  RequestPreviewSchema,
  RoutingError,
  TargetSchema,
  isRetryableStatus,
  resolveRoute,
  type AiProvider,
  type RequestPreview,
} from '../llm/routing.ts';

function mixedAtlasLabel(p: ProvenanceEntry): string {
  if (p.provider) return '';
  const match = /; (?:sources|providers): (.+)$/.exec(p.notes ?? '');
  return match ? ` — ${match[1]}` : '';
}

function imageErrorRetryable(err: unknown): boolean {
  if (err instanceof TypeError) return true; // fetch network failure
  if (!(err instanceof ToolExecutionError) || err.code !== 'IO_ERROR') return false;
  if (typeof err.details?.retryable === 'boolean') return err.details.retryable;
  const status = err.details?.status;
  if (typeof status === 'number') return isRetryableStatus(status);
  return /returned no image data/.test(err.message);
}

function renderPrompt(
  preset: StylePreset,
  assetClass: keyof StylePreset['targetResolutions'],
  slots: Record<string, string>,
): string {
  const templateSlots = extractTemplateSlots(preset.promptTemplate);
  for (const required of new Set([...preset.requiredSlots, ...templateSlots])) {
    const val = slots[required];
    if (typeof val !== 'string' || val.trim().length === 0) {
      throw new ToolExecutionError(
        'INVALID_INPUT',
        `Missing required prompt slot "${required}" for preset "${preset.id}"`,
        { path: `slots.${required}` },
      );
    }
  }

  let prompt = preset.promptTemplate.replace(/\{([a-z][a-z0-9_]*)\}/g, (_, key: string) => slots[key] ?? '');
  const targetRes = preset.targetResolutions[assetClass];
  const extras: string[] = [
    `Asset class: ${assetClass} (single static asset or rig part; no animation frames).`,
    `Palette colors: ${preset.palette.join(', ')}.`,
    `Background mode: ${preset.backgroundMode}${preset.chromaKeyHex ? ` (${preset.chromaKeyHex})` : ''}.`,
  ];
  if (targetRes) {
    extras.push(`Target resolution: ${targetRes.width}x${targetRes.height} (grid ${preset.gridSize}px).`);
  }
  if (preset.negativeConstraints.length > 0) {
    extras.push(`Avoid: ${preset.negativeConstraints.join('; ')}.`);
  }
  prompt = `${prompt.trim()}\n${extras.join(' ')}`;
  return prompt;
}

function extensionFromMime(mimeType: string): string {
  if (mimeType.includes('png')) return '.png';
  if (mimeType.includes('jpeg') || mimeType.includes('jpg')) return '.jpg';
  if (mimeType.includes('webp')) return '.webp';
  return '.png';
}

export function registerArtTools(registry: ToolRegistry): void {
  // 1. art.validatePreset
  registry.register(
    defineTool({
      name: 'art.validatePreset',
      description:
        'Validate one style preset by id or path, or all presets in content/assets/presets/. Checks schema, palette, grid alignment, template slots, and reference image paths.',
      inputSchema: z.strictObject({
        presetId: z.string().min(1).optional(),
        path: z.string().min(1).optional(),
        failOnInvalid: failOnInvalidField,
      }),
      outputSchema: z.strictObject({
        ...validationResultFields,
        valid: z.boolean(),
        checkedCount: z.number().int().min(0),
        reports: z.array(
          z.strictObject({
            id: z.string().nullable(),
            path: z.string(),
            valid: z.boolean(),
            slots: z.array(z.string()),
            issues: z.array(
              z.strictObject({
                path: z.string(),
                message: z.string(),
                severity: z.enum(['error', 'warning']),
              }),
            ),
          }),
        ),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Read-only validation of preset JSON files on disk.',
      handler: (input, ctx) => {
        const files: string[] = [];
        if (input.path) {
          files.push(resolveInsideRepo(ctx.repoRoot, input.path));
        } else if (input.presetId) {
          files.push(join(ctx.contentDir, 'assets', 'presets', `${input.presetId}.json`));
        } else {
          files.push(...listPresetFiles(ctx.contentDir));
        }
        const reports = files.map((f) => validatePresetFile(ctx.repoRoot, f));
        const counts = countsFromIssues(reports.flatMap((r) => r.issues));
        enforceFailOnInvalid('art.validatePreset', input.failOnInvalid, counts, reports.flatMap((r) => r.issues));
        return {
          ...counts,
          valid: reports.every((r) => r.valid),
          checkedCount: reports.length,
          reports,
        };
      },
    }),
  );

  // 2. art.generate
  registry.register(
    defineTool({
      name: 'art.generate',
      description:
        'Generate raw staged art assets from a style preset, asset class, prompt slots, and seed using Gemini (default) or OpenAI. Writes raw outputs and provenance records to a staging directory.',
      inputSchema: z.strictObject({
        presetId: z.string().min(1),
        assetClass: AssetClassSchema,
        slots: z.record(z.string(), z.string()),
        seed: z.number().int(),
        count: z.number().int().min(1).max(8).default(1),
        name: z
          .string()
          .regex(/^[a-z][a-z0-9_-]*$/)
          .optional(),
        extraReferenceImages: z.array(z.string().min(1)).default([]),
        provider: AiProviderSchema.optional().describe('Image provider: gemini or openai. Defaults to tools/assets/models.json.'),
        model: z.string().min(1).optional().describe('Model ID for the selected provider. Defaults to the configured model.'),
        size: ImageSizeSchema.optional().describe('OpenAI only: WIDTHxHEIGHT or auto. Defaults to a size matching the preset aspect ratio.'),
        quality: ImageQualitySchema.optional().describe('OpenAI only: defaults to the preset imageQuality, then the configured quality for the asset class.'),
        background: ImageBackgroundSchema.optional().describe('OpenAI only: defaults from the preset backgroundMode.'),
        stagingDir: z.string().min(1).default('.staging/art'),
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        presetId: z.string(),
        assetClass: AssetClassSchema,
        model: z.string(),
        provider: AiProviderSchema.optional(),
        requests: z.array(RequestPreviewSchema).optional().describe('dryRun only: the HTTP requests that would be sent, without credentials.'),
        fallbacks: TargetSchema.array().optional(),
        promptHash: z.string(),
        resolvedPrompt: z.string(),
        stagedFiles: z.array(
          z.strictObject({
            path: z.string(),
            provenancePath: z.string(),
            seed: z.number().int(),
            mimeType: z.string(),
            bytes: z.number().int().min(0),
            sha256: z.string().optional(),
          }),
        ),
        provenance: ProvenanceEntrySchema,
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED', 'MISSING_KEY', 'IO_ERROR'],
      sideEffect: 'generate',
      supportsDryRun: true,
      idempotency: 'conditionally-idempotent',
      idempotencyNotes:
        'Uses deterministic derived per-item seeds and prompt hashes; remote image model sampling may still vary across API versions.',
      deterministicSeedField: 'seed',
      handler: async (input, ctx) => {
        const { preset, path: presetAbsPath } = loadPresetById(ctx.contentDir, input.presetId);
        const modelsCfg = loadAssetsModelsConfig(ctx.repoRoot);
        let route: ReturnType<typeof resolveRoute>;
        try {
          route = resolveRoute(modelsCfg.image, modelsCfg.alternateProviders, {
            provider: input.provider,
            model: input.model,
          }, { legacyGeminiFallbacks: true });
        } catch (err) {
          if (err instanceof RoutingError) throw new ToolExecutionError(err.code, err.message);
          throw err;
        }
        const model = route.model;
        const usesOpenAi = route.chain.some((t) => t.provider === 'openai');
        if (!usesOpenAi && (input.size !== undefined || input.quality !== undefined || input.background !== undefined)) {
          throw new ToolExecutionError('INVALID_INPUT', 'size, quality and background are supported only with provider "openai".', {
            path: input.size !== undefined ? 'size' : input.quality !== undefined ? 'quality' : 'background',
          });
        }
        if (input.size !== undefined) {
          const problem = validateOpenAiSize(input.size);
          if (problem) throw new ToolExecutionError('INVALID_INPUT', problem, { path: 'size' });
        }
        const resolvedPrompt = renderPrompt(preset, input.assetClass, input.slots);
        const promptHash = sha256Text(resolvedPrompt);

        const refPaths = [...preset.referenceImages, ...input.extraReferenceImages];
        const refs = refPaths.map((rel) => {
          const abs = resolveInsideRepo(ctx.repoRoot, rel);
          if (!existsSync(abs)) {
            throw new ToolExecutionError('NOT_FOUND', `Reference image not found: ${rel}`, {
              path: 'referenceImages',
            });
          }
          return loadReferenceImage(abs, rel);
        });

        const imagePlan: OpenAiImagePlan = {
          preset,
          assetClass: input.assetClass,
          options: {
            ...(input.size !== undefined ? { size: input.size } : {}),
            ...(input.quality !== undefined ? { quality: input.quality } : {}),
            ...(input.background !== undefined ? { background: input.background } : {}),
          },
        };
        const buildImageRequest = (chainIndex: number, itemSeed: number): RequestPreview => {
          const target = route.chain[chainIndex];
          if (target.provider === 'openai') {
            return buildOpenAiImageRequest(
              { model: target.model, prompt: resolvedPrompt, seed: itemSeed, referenceImages: refs },
              imagePlan,
              route.routes[chainIndex] as ImageProviderConfig,
            );
          }
          const modelName = target.model.replace(/^models\//, '');
          return {
            provider: 'gemini',
            model: modelName,
            method: 'POST',
            url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`,
            headers: { 'content-type': 'application/json' },
            body: {
              contents: [{
                role: 'user',
                parts: [
                  ...refs.map((ref) => ({ inlineData: { mimeType: ref.mimeType, data: ref.base64 } })),
                  { text: resolvedPrompt },
                ],
              }],
              generationConfig: { responseModalities: ['IMAGE', 'TEXT'], seed: itemSeed },
            },
          };
        };

        const baseName = input.name ?? `${input.presetId}_${input.assetClass}_s${input.seed}`;
        const stagingRootAbs = resolveInsideRepo(ctx.repoRoot, input.stagingDir);
        const rng = new SeededRng(input.seed);
        const itemSeeds: number[] = [];
        for (let i = 0; i < input.count; i++) {
          itemSeeds.push(i === 0 ? input.seed : rng.intRange(1, 0x7fffffff));
        }

        const timestamp = new Date().toISOString();
        const stagedFiles: Array<{
          path: string;
          provenancePath: string;
          seed: number;
          mimeType: string;
          bytes: number;
          sha256?: string;
        }> = [];

        if (input.dryRun) {
          const plannedOutputs: string[] = [];
          for (let i = 0; i < input.count; i++) {
            const fileName = input.count === 1 ? `${baseName}.png` : `${baseName}_${i + 1}.png`;
            const outAbs = join(stagingRootAbs, fileName);
            const relOut = toPosixRelPath(ctx.repoRoot, outAbs);
            plannedOutputs.push(relOut);
            stagedFiles.push({
              path: relOut,
              provenancePath: `${relOut}.provenance.json`,
              seed: itemSeeds[i],
              mimeType: 'image/png',
              bytes: 0,
            });
          }
          const provenance: ProvenanceEntry = {
            schemaVersion: 1,
            timestamp,
            tool: 'art.generate',
            discipline: 'art',
            provider: route.provider,
            model,
            promptHash,
            seed: input.seed,
            inputs: [toPosixRelPath(ctx.repoRoot, presetAbsPath), ...refPaths],
            outputs: plannedOutputs,
            notes: `dryRun preview for preset ${preset.id} (${input.assetClass})`,
          };
          return {
            presetId: preset.id,
            assetClass: input.assetClass,
            model,
            provider: route.provider,
            requests: itemSeeds.map((s) => previewRequest(buildImageRequest(0, s), refs)),
            fallbacks: route.chain.slice(1),
            promptHash,
            resolvedPrompt,
            stagedFiles,
            provenance,
          };
        }

        const provider = getImageProvider(route.provider);
        mkdirSync(stagingRootAbs, { recursive: true });
        const outputRelPaths: string[] = [];
        const used: { provider: AiProvider; model: string; driverModel?: string; imageModel?: string }[] = [];

        for (let i = 0; i < input.count; i++) {
          const itemSeed = itemSeeds[i];
          let gen!: Awaited<ReturnType<typeof provider.generate>>;
          let usedProvider: AiProvider = route.provider;
          let usedProviderName = provider.providerName;
          for (let c = 0; c < route.chain.length; c++) {
            const target = route.chain[c];
            const current = target.provider === route.provider ? provider : getImageProvider(target.provider);
            try {
              gen = await current.generate({
                model: target.model,
                prompt: resolvedPrompt,
                seed: itemSeed,
                referenceImages: refs,
                ...(target.provider === 'openai' ? { openaiRequest: buildImageRequest(c, itemSeed) } : {}),
              });
              usedProvider = target.provider;
              usedProviderName = current.providerName;
              break;
            } catch (err) {
              if (c === route.chain.length - 1 || !imageErrorRetryable(err)) throw err;
            }
          }
          used.push({
            provider: usedProvider,
            model: gen.model || route.model,
            ...(gen.driverModel ? { driverModel: gen.driverModel } : {}),
            ...(gen.imageModel ? { imageModel: gen.imageModel } : {}),
          });
          const ext = extensionFromMime(gen.mimeType);
          const fileName = input.count === 1 ? `${baseName}${ext}` : `${baseName}_${i + 1}${ext}`;
          const outAbs = join(stagingRootAbs, fileName);
          writeFileSync(outAbs, gen.bytes);
          const relOut = toPosixRelPath(ctx.repoRoot, outAbs);
          outputRelPaths.push(relOut);

          const itemProv: ProvenanceEntry = {
            schemaVersion: 1,
            timestamp,
            tool: 'art.generate',
            discipline: 'art',
            provider: usedProvider,
            model: gen.model,
            ...(gen.driverModel ? { driverModel: gen.driverModel } : {}),
            ...(gen.imageModel ? { imageModel: gen.imageModel } : {}),
            promptHash,
            seed: itemSeed,
            inputs: [toPosixRelPath(ctx.repoRoot, presetAbsPath), ...refPaths],
            outputs: [relOut],
            notes: `Generated ${input.assetClass} via ${usedProviderName} (${preset.id})${gen.driverModel && gen.imageModel ? `; driver=${gen.driverModel}, image=${gen.imageModel}` : ''}`,
          };
          const provAbs = writeProvenanceSidecar(outAbs, itemProv);
          stagedFiles.push({
            path: relOut,
            provenancePath: toPosixRelPath(ctx.repoRoot, provAbs),
            seed: itemSeed,
            mimeType: gen.mimeType,
            bytes: gen.bytes.length,
            sha256: sha256Buffer(gen.bytes),
          });
        }

        const fellBack = route.chain.length > 1 && used.some((u) => u.provider !== route.provider);
        const firstUsed = used[0];
        const resultModel = route.provider === 'gemini' && route.chain.length === 1
          ? model
          : [...new Set(used.map((u) => u.model))].join(', ') || model;
        const provenance: ProvenanceEntry = {
          schemaVersion: 1,
          timestamp,
          tool: 'art.generate',
          discipline: 'art',
          ...(!fellBack ? { provider: firstUsed?.provider ?? route.provider } : {}),
          model: resultModel,
          ...(firstUsed?.driverModel ? { driverModel: firstUsed.driverModel } : {}),
          ...(firstUsed?.imageModel ? { imageModel: firstUsed.imageModel } : {}),
          promptHash,
          seed: input.seed,
          inputs: [toPosixRelPath(ctx.repoRoot, presetAbsPath), ...refPaths],
          outputs: outputRelPaths,
          notes: `Generated ${input.count} ${input.assetClass} asset(s) from preset ${preset.id}${fellBack ? `; providers: ${used.map((u) => `${u.provider} (${u.model})`).join(', ')}` : ''}`,
        };

        return {
          presetId: preset.id,
          assetClass: input.assetClass,
          model: resultModel,
          provider: firstUsed?.provider ?? route.provider,
          promptHash,
          resolvedPrompt,
          stagedFiles,
          provenance,
        };
      },
    }),
  );

  // 3. art.process
  registry.register(
    defineTool({
      name: 'art.process',
      description:
        'Deterministically process a staged image: background removal, trim/pad/nearest-neighbour resize to grid, palette quantization with dithering, edge despill, pixel outline, and optional layer splitting for rig/tween parts.',
      inputSchema: z.strictObject({
        inputPath: z.string().min(1),
        outputPath: z.string().min(1),
        presetId: z.string().min(1).optional(),
        assetClass: AssetClassSchema.optional(),
        removeBackground: z
          .strictObject({
            mode: z.enum(['none', 'chroma', 'edge_flood']),
            keyColor: HexColorSchema.optional(),
            tolerance: z.number().int().min(0).max(255).default(32),
          })
          .optional(),
        quantize: z
          .strictObject({
            enabled: z.boolean().default(true),
            palette: z.array(HexColorSchema).min(2).optional(),
            dither: DitherModeSchema.default('none'),
          })
          .optional(),
        resize: z
          .strictObject({
            width: z.number().int().min(1).max(4096),
            height: z.number().int().min(1).max(4096),
            trim: z.boolean().default(true),
            padMode: z.enum(['center', 'bottom_center', 'top_left']).default('center'),
            snapToGrid: z.number().int().min(1).max(512).optional(),
            filter: ResizeFilterSchema.default('nearest'),
          })
          .optional(),
        edgeDespill: z
          .strictObject({
            enabled: z.boolean().default(true),
            edgeWidth: z.number().int().min(1).max(64).default(12)
              .describe('Only change pixels within this many pixels of a transparent pixel or the image border.'),
            hueMin: z.number().min(0).max(360).default(60)
              .describe('Start of the hue range in degrees. If greater than hueMax, the range wraps through 0.'),
            hueMax: z.number().min(0).max(360).default(170),
            minSaturation: z.number().min(0).max(1).default(0.2),
            minBrightness: z.number().min(0).max(1).default(0),
            rimStrength: z.number().min(0).max(1).default(0.5)
              .describe('Share of the darkened original colour kept on outer edges. 0 replaces it with the interior colour.'),
            rimMaxBrightness: z.number().min(0).max(1).default(0.48),
            rimColor: HexColorSchema.optional()
              .describe('Optional colour to blend into the retained outer rim.'),
            overlapZones: z.array(z.strictObject({
              x: z.number().min(0).max(4096),
              y: z.number().min(0).max(4096),
              width: z.number().positive().max(4096),
              height: z.number().positive().max(4096),
            })).max(1024).default([])
              .describe('Rectangles in pixels after resizing, before layer splitting. Matching colours inside these rectangles are replaced completely.'),
          })
          .optional(),
        mask: ShapeMaskSchema.optional(),
        outline: z
          .strictObject({
            enabled: z.boolean().default(false),
            color: HexColorSchema.default('#000000'),
            thickness: z.number().int().min(1).max(4).default(1),
          })
          .optional(),
        splitLayers: z
          .array(
            z.strictObject({
              name: z.string().regex(/^[a-z][a-z0-9_-]*$/),
              x: z.number().int().min(0),
              y: z.number().int().min(0),
              width: z.number().int().min(1),
              height: z.number().int().min(1),
              maskColor: HexColorSchema.optional(),
              maskTolerance: z.number().int().min(0).max(255).default(16),
            }),
          )
          .optional(),
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        inputPath: z.string(),
        outputPath: z.string(),
        sourceDimensions: z.strictObject({ width: z.number().int(), height: z.number().int() }),
        outputDimensions: z.strictObject({ width: z.number().int(), height: z.number().int() }),
        stepsApplied: z.array(z.string()),
        sha256: z.string().optional(),
        layers: z.array(
          z.strictObject({
            name: z.string(),
            path: z.string(),
            width: z.number().int(),
            height: z.number().int(),
            nonTransparentPixels: z.number().int(),
          }),
        ),
        written: z.boolean(),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes:
        'Purely deterministic pixel pipeline: identical inputs and options always produce byte-identical PNG output.',
      handler: (input, ctx) => {
        const inAbs = resolveInsideRepo(ctx.repoRoot, input.inputPath);
        const outAbs = resolveInsideRepo(ctx.repoRoot, input.outputPath);
        if (!existsSync(inAbs)) {
          throw new ToolExecutionError('NOT_FOUND', `Input image not found: ${input.inputPath}`, {
            path: 'inputPath',
          });
        }

        const preset = input.presetId ? loadPresetById(ctx.contentDir, input.presetId).preset : null;
        let img = readImageFile(inAbs);
        const sourceDimensions = { width: img.width, height: img.height };
        const stepsApplied: string[] = [];

        // 1. Background removal
        const bgMode =
          input.removeBackground?.mode ??
          (preset && preset.backgroundMode !== 'opaque' && preset.backgroundMode !== 'transparent'
            ? 'chroma'
            : 'none');
        if (bgMode !== 'none') {
          const explicitHex = input.removeBackground?.keyColor ?? preset?.chromaKeyHex;
          const keyColor =
            explicitHex
              ? parseHexColor(explicitHex)
              : preset
                ? inferKeyColor(preset.backgroundMode) ?? undefined
                : undefined;
          img = removeBackground(img, {
            mode: bgMode,
            keyColor,
            tolerance: input.removeBackground?.tolerance ?? 32,
          });
          stepsApplied.push(`removeBackground:${bgMode}`);
        }

        // 2. Resize / trim / pad
        const presetRes =
          preset && input.assetClass ? preset.targetResolutions[input.assetClass] : undefined;
        const resizeOpts =
          input.resize ??
          (presetRes
            ? {
                width: presetRes.width,
                height: presetRes.height,
                trim: true,
                padMode: 'center' as const,
                snapToGrid: preset?.gridSize,
              }
            : undefined);
        if (resizeOpts) {
          img = resizeImage(img, resizeOpts);
          stepsApplied.push(`resize:${img.width}x${img.height}`);
        }

        // 3. Palette quantization
        const quantizeEnabled = input.quantize?.enabled ?? (Boolean(preset) && preset?.paletteMode !== 'painterly');
        const palette = input.quantize?.palette ?? preset?.palette;
        if (quantizeEnabled && palette && palette.length >= 2) {
          const dither = input.quantize?.dither ?? preset?.defaultDither ?? 'none';
          img = quantizePalette(img, palette, dither);
          stepsApplied.push(`quantize:${palette.length}colors:${dither}`);
        }

        // Edge despill changes colour only, so existing pivots and crops remain valid.
        if (input.edgeDespill?.enabled) {
          img = despillEdges(img, input.edgeDespill);
          stepsApplied.push(
            'edgeDespill:' + input.edgeDespill.edgeWidth + 'px:' + input.edgeDespill.overlapZones.length + 'zones',
          );
        }

        // 4. Outline
        const outlineCfg = input.outline ?? preset?.defaultOutline;
        if (outlineCfg?.enabled) {
          img = applyOutline(img, outlineCfg.color, outlineCfg.thickness);
          stepsApplied.push(`outline:${outlineCfg.color}:${outlineCfg.thickness}px`);
        }

        // Masking changes only alpha, preserving the canvas and its pivots.
        if (input.mask) {
          img = applyShapeMask(img, input.mask);
          stepsApplied.push(
            'mask:' + input.mask.shape.type + ':' + input.mask.keep + ':' + input.mask.feather + 'px',
          );
        }

        // 5. Optional layer splitting for rig/tween parts
        const outDir = dirname(outAbs);
        const outExt = extname(outAbs) || '.png';
        const outStem = basename(outAbs, outExt);
        const layerOutputs: Array<{
          name: string;
          path: string;
          width: number;
          height: number;
          nonTransparentPixels: number;
        }> = [];
        const layerImages: Array<{ absPath: string; img: typeof img }> = [];

        if (input.splitLayers && input.splitLayers.length > 0) {
          for (const spec of input.splitLayers) {
            const extracted = extractLayerRegion(img, spec);
            const layerAbs = join(outDir, `${outStem}_${spec.name}.png`);
            layerOutputs.push({
              name: spec.name,
              path: toPosixRelPath(ctx.repoRoot, layerAbs),
              width: extracted.image.width,
              height: extracted.image.height,
              nonTransparentPixels: extracted.nonTransparentPixels,
            });
            layerImages.push({ absPath: layerAbs, img: extracted.image });
          }
          stepsApplied.push(`splitLayers:${input.splitLayers.length}`);
        }

        let sha256: string | undefined;
        if (!input.dryRun) {
          mkdirSync(outDir, { recursive: true });
          const encoded = writePngFile(outAbs, img);
          sha256 = sha256Buffer(encoded);
          for (const layer of layerImages) {
            writePngFile(layer.absPath, layer.img);
          }

          // Carry forward provenance sidecar if present on input
          const priorProv = readProvenanceSidecar(inAbs);
          const nextProv: ProvenanceEntry = {
            schemaVersion: 1,
            timestamp: new Date().toISOString(),
            tool: 'art.process',
            discipline: 'art',
            ...(priorProv?.provider ? { provider: priorProv.provider } : {}),
            ...(priorProv?.model ? { model: priorProv.model } : {}),
            ...(priorProv?.promptHash ? { promptHash: priorProv.promptHash } : {}),
            ...(priorProv?.seed !== undefined ? { seed: priorProv.seed } : {}),
            inputs: [toPosixRelPath(ctx.repoRoot, inAbs)],
            outputs: [
              toPosixRelPath(ctx.repoRoot, outAbs),
              ...layerOutputs.map((l) => l.path),
            ],
            notes: `Processed (${stepsApplied.join(', ')})${priorProv?.notes ? ` | prior: ${priorProv.notes}` : ''}`,
          };
          writeProvenanceSidecar(outAbs, nextProv);
        }

        return {
          inputPath: toPosixRelPath(ctx.repoRoot, inAbs),
          outputPath: toPosixRelPath(ctx.repoRoot, outAbs),
          sourceDimensions,
          outputDimensions: { width: img.width, height: img.height },
          stepsApplied,
          ...(sha256 ? { sha256 } : {}),
          layers: layerOutputs,
          written: !input.dryRun,
        };
      },
    }),
  );

  // 4. art.pack
  registry.register(
    defineTool({
      name: 'art.pack',
      description:
        'Deterministically pack static sprites or rig parts into a sprite-sheet PNG and typed SpriteAtlas JSON.',
      inputSchema: z.strictObject({
        atlasId: AssetIdSchema,
        inputs: z
          .array(
            z.strictObject({
              name: z.string().min(1),
              path: z.string().min(1),
              pivotX: z.number().min(0).max(1).default(0.5),
              pivotY: z.number().min(0).max(1).default(0.5),
              part: z.string().min(1).optional(),
            }),
          )
          .min(1),
        outputImagePath: z.string().min(1),
        outputAtlasPath: z.string().min(1),
        padding: z.number().int().min(0).max(32).default(1),
        maxWidth: z.number().int().min(16).max(4096).default(2048),
        powerOfTwo: z.boolean().default(false),
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        atlas: SpriteAtlasSchema,
        outputImagePath: z.string(),
        outputAtlasPath: z.string(),
        frameCount: z.number().int().min(1),
        imageSha256: z.string().optional(),
        written: z.boolean(),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes: 'Deterministic shelf packing sorted by height descending then frame name ascending.',
      handler: (input, ctx) => {
        const outImgAbs = resolveInsideRepo(ctx.repoRoot, input.outputImagePath);
        const outAtlasAbs = resolveInsideRepo(ctx.repoRoot, input.outputAtlasPath);
        const seenNames = new Set<string>();
        const items = input.inputs.map((item) => {
          if (seenNames.has(item.name)) {
            throw new ToolExecutionError('INVALID_INPUT', `Duplicate frame name "${item.name}"`, {
              path: 'inputs',
            });
          }
          seenNames.add(item.name);
          const abs = resolveInsideRepo(ctx.repoRoot, item.path);
          if (!existsSync(abs)) {
            throw new ToolExecutionError('NOT_FOUND', `Sprite input not found: ${item.path}`, {
              path: 'inputs',
            });
          }
          return {
            name: item.name,
            image: readImageFile(abs),
            pivotX: item.pivotX,
            pivotY: item.pivotY,
            part: item.part,
          };
        });

        const relImgPath = toPosixRelPath(ctx.repoRoot, outImgAbs);
        const { image, atlas } = packSpriteAtlas({
          atlasId: input.atlasId,
          imageRelPath: relImgPath,
          items,
          padding: input.padding,
          maxWidth: input.maxWidth,
          powerOfTwo: input.powerOfTwo,
        });

        let imageSha256: string | undefined;
        if (!input.dryRun) {
          mkdirSync(dirname(outImgAbs), { recursive: true });
          mkdirSync(dirname(outAtlasAbs), { recursive: true });
          const encoded = writePngFile(outImgAbs, image);
          imageSha256 = sha256Buffer(encoded);
          writeFileSync(outAtlasAbs, JSON.stringify(atlas, null, 2) + '\n', 'utf8');
          // Carry provenance from the packed inputs so promotion records the atlas in the AI log.
          const sources = input.inputs.map((it) => readProvenanceSidecar(resolveInsideRepo(ctx.repoRoot, it.path)));
          const prior = sources.find((p) => p !== null);
          if (prior) {
            const models = [...new Set(sources.flatMap((p) => (p?.model ? [p.model] : [])))];
            const providers = [...new Set(sources.flatMap((p) => (p?.provider ? [p.provider] : [])))];
            const packed: ProvenanceEntry = {
              schemaVersion: 1,
              timestamp: new Date().toISOString(),
              tool: 'art.pack',
              discipline: 'art',
              ...(providers.length === 1 ? { provider: providers[0] } : {}),
              ...(models.length > 0 ? { model: models.join(', ') } : {}),
              inputs: input.inputs.map((it) => toPosixRelPath(ctx.repoRoot, resolveInsideRepo(ctx.repoRoot, it.path))),
              outputs: [relImgPath, toPosixRelPath(ctx.repoRoot, outAtlasAbs)],
              notes: `Packed ${input.inputs.length} sprite(s) into atlas ${input.atlasId}${providers.length > 1 ? `; sources: ${sources.flatMap((p) => (p?.provider ? [`${p.provider}${p.model ? ` (${p.model})` : ''}`] : [])).join(', ')}` : ''}`,
            };
            writeProvenanceSidecar(outImgAbs, packed);
            writeProvenanceSidecar(outAtlasAbs, packed);
          }
        }

        return {
          atlas,
          outputImagePath: relImgPath,
          outputAtlasPath: toPosixRelPath(ctx.repoRoot, outAtlasAbs),
          frameCount: Object.keys(atlas.frames).length,
          ...(imageSha256 ? { imageSha256 } : {}),
          written: !input.dryRun,
        };
      },
    }),
  );

  // 5. art.check
  registry.register(
    defineTool({
      name: 'art.check',
      description:
        'Consistency check gate for art assets against a style preset: palette compliance %, grid/size compliance, and transparent background check.',
      inputSchema: z.strictObject({
        presetId: z.string().min(1),
        paths: z.array(z.string().min(1)).min(1),
        assetClass: AssetClassSchema.optional(),
        minPaletteCompliance: z.number().min(0).max(100).optional(),
        requireTransparentBg: z.boolean().optional(),
        requireExactSize: z.boolean().optional(),
        failOnInvalid: failOnInvalidField,
      }),
      outputSchema: z.strictObject({
        ...validationResultFields,
        presetId: z.string(),
        checkedCount: z.number().int().min(1),
        failedCount: z.number().int().min(0),
        results: z.array(
          z.strictObject({
            path: z.string(),
            width: z.number().int(),
            height: z.number().int(),
            opaquePixels: z.number().int(),
            transparentPixels: z.number().int(),
            paletteCompliancePct: z.number(),
            offPalettePixels: z.number().int(),
            sampleOffPaletteColors: z.array(z.string()),
            gridAligned: z.boolean(),
            matchesTargetResolution: z.boolean().nullable(),
            hasTransparentBackground: z.boolean(),
            passed: z.boolean(),
            issues: z.array(z.string()),
          }),
        ),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Read-only pixel inspection against the specified style preset.',
      handler: (input, ctx) => {
        const { preset } = loadPresetById(ctx.contentDir, input.presetId);
        const results = input.paths.map((relPath) => {
          const abs = resolveInsideRepo(ctx.repoRoot, relPath);
          if (!existsSync(abs)) {
            throw new ToolExecutionError('NOT_FOUND', `Image not found: ${relPath}`, {
              path: 'paths',
            });
          }
          const img = readImageFile(abs);
          const check = checkImageConsistency(img, preset, {
            assetClass: input.assetClass,
            minPaletteCompliance: input.minPaletteCompliance,
            requireTransparentBg: input.requireTransparentBg,
            requireExactSize: input.requireExactSize,
          });
          return { path: toPosixRelPath(ctx.repoRoot, abs), ...check };
        });

        const failedCount = results.filter((r) => !r.passed).length;
        const counts = { passed: failedCount === 0, errorCount: failedCount, warningCount: 0 };
        enforceFailOnInvalid('art.check', input.failOnInvalid, counts, results.filter((r) => !r.passed));
        return {
          ...counts,
          presetId: preset.id,
          checkedCount: results.length,
          failedCount,
          results,
        };
      },
    }),
  );

  // 6. art.promote
  registry.register(
    defineTool({
      name: 'art.promote',
      description:
        'Promote an approved staged art asset (image or atlas) into public/assets/art/, register it in content/assets/manifest.json with sha256 and provenance, and append an AI_LOG disclosure entry.',
      inputSchema: z.strictObject({
        id: AssetIdSchema,
        sourcePath: z.string().min(1),
        targetPath: z.string().min(1).optional(),
        kind: z.enum(['image', 'data']).default('image'),
        tags: z.array(TagSchema).optional().describe('Manifest tags. Omit to use [] for a new asset, or to keep the existing tags when overwriting.'),
        preload: z.boolean().optional().describe('False skips boot preloading for reference-only assets. Defaults to false for files under docs/, otherwise true. Omit to keep the existing value when overwriting.'),
        overwrite: z.boolean().default(false),
        provenance: ProvenanceEntrySchema.optional(),
        recordAiLog: z.boolean().default(true),
        aiLogReviewNote: z.string().default('Reviewed and promoted via art.promote'),
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        action: z.enum(['created', 'updated']),
        entry: AssetManifestEntrySchema,
        manifestPath: z.string(),
        aiLogRow: z.string().optional(),
        written: z.boolean(),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'ALREADY_EXISTS', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'conditionally-idempotent',
      idempotencyNotes: 'Idempotent when overwrite: true; returns ALREADY_EXISTS if id exists and overwrite is false.',
      handler: (input, ctx) => {
        const srcAbs = resolveInsideRepo(ctx.repoRoot, input.sourcePath);
        if (!existsSync(srcAbs)) {
          throw new ToolExecutionError('NOT_FOUND', `Staged source file not found: ${input.sourcePath}`, {
            path: 'sourcePath',
          });
        }

        const ext = extname(srcAbs) || (input.kind === 'image' ? '.png' : '.json');
        const safeFileName = input.id.replace(/[^a-z0-9_.-]/gi, '_') + ext;
        const targetRel = input.targetPath ?? `public/assets/art/${safeFileName}`;
        const targetAbs = resolveInsideRepo(ctx.repoRoot, targetRel);
        const sha256 = sha256File(srcAbs);

        const sidecarProv = readProvenanceSidecar(srcAbs);
        const provenance: ProvenanceEntry | undefined =
          input.provenance ??
          (sidecarProv
            ? {
                ...sidecarProv,
                outputs: [toPosixRelPath(ctx.repoRoot, targetAbs)],
              }
            : undefined);

        const previousEntry = readAssetManifest(ctx.contentDir).assets.find((a) => a.id === input.id);
        const promotePreload = resolvePromotePreload(input.preload, input.overwrite ? previousEntry : undefined, toPosixRelPath(ctx.repoRoot, targetAbs));

        const entry: AssetManifestEntry = {
          id: input.id,
          kind: input.kind,
          path: toPosixRelPath(ctx.repoRoot, targetAbs),
          sha256,
          ...(promotePreload !== undefined ? { preload: promotePreload } : {}),
          tags: input.tags ?? (input.overwrite ? (readAssetManifest(ctx.contentDir).assets.find((a) => a.id === input.id)?.tags ?? []) : []),
          ...(provenance ? { provenance } : {}),
        };

        const manifest = readAssetManifest(ctx.contentDir);
        const { manifest: nextManifest, action } = upsertAssetManifestEntry(
          manifest,
          entry,
          input.overwrite,
        );

        // Atlas JSON: its `image` points at the staged sheet, which is not shipped. Rewrite it to the
        // promoted sheet next to the atlas, as a URL relative to the atlas file (what AssetLoader fetches).
        let atlasOut: string | undefined;
        let atlasProv: ProvenanceEntry | undefined;
        if (input.kind === 'data' && ext === '.json') {
          let rawJson: unknown;
          try {
            rawJson = JSON.parse(readFileSync(srcAbs, 'utf8')) as unknown;
          } catch {
            rawJson = undefined;
          }
          const atlasParsed = SpriteAtlasSchema.safeParse(rawJson);
          if (atlasParsed.success) {
            const atlas = atlasParsed.data;
            const imageName = basename(atlas.image);
            const imageAbs = join(dirname(targetAbs), imageName);
            if (!existsSync(imageAbs)) {
              throw new ToolExecutionError(
                'NOT_FOUND',
                `Atlas "${atlas.id}" references image "${atlas.image}", but ${toPosixRelPath(ctx.repoRoot, imageAbs)} does not exist. Promote the atlas image into the same folder first (same file name).`,
                { path: 'sourcePath', details: { atlasImage: atlas.image, expected: toPosixRelPath(ctx.repoRoot, imageAbs) } },
              );
            }
            atlasOut = JSON.stringify({ ...atlas, image: imageName }, null, 2) + '\n';
            atlasProv = readProvenanceSidecar(resolveInsideRepo(ctx.repoRoot, atlas.image)) ?? readProvenanceSidecar(imageAbs) ?? undefined;
          }
        }
        const effectiveProv: ProvenanceEntry | undefined =
          provenance ??
          (atlasProv
            ? { ...atlasProv, outputs: [toPosixRelPath(ctx.repoRoot, targetAbs)], notes: `Promoted atlas JSON${atlasProv.notes ? ` | prior: ${atlasProv.notes}` : ''}` }
            : undefined);
        if (effectiveProv && !provenance) entry.provenance = effectiveProv;
        if (atlasOut !== undefined) entry.sha256 = sha256Text(atlasOut);

        const aiLogRow =
          input.recordAiLog && effectiveProv
            ? formatAiLogRow({
                discipline: effectiveProv.discipline,
                toolAndModel: provenanceLogLabel(effectiveProv) + mixedAtlasLabel(effectiveProv),
                purpose: `Promoted asset ${entry.id} -> ${entry.path}`,
                review: input.aiLogReviewNote,
              })
            : undefined;

        let manifestPath = toPosixRelPath(ctx.repoRoot, join(ctx.contentDir, 'assets', 'manifest.json'));
        if (!input.dryRun) {
          mkdirSync(dirname(targetAbs), { recursive: true });
          if (atlasOut !== undefined) {
            writeFileSync(targetAbs, atlasOut, 'utf8');
          } else if (srcAbs !== targetAbs) {
            copyFileSync(srcAbs, targetAbs);
          }
          manifestPath = toPosixRelPath(ctx.repoRoot, writeAssetManifest(ctx.contentDir, nextManifest));
          if (aiLogRow) {
            appendAiLogRow(ctx.repoRoot, aiLogRow);
          }
        }

        return {
          action,
          entry,
          manifestPath,
          ...(aiLogRow ? { aiLogRow } : {}),
          written: !input.dryRun,
        };
      },
    }),
  );

  // 7. art.list
  registry.register(
    defineTool({
      name: 'art.list',
      description:
        'List assets registered in content/assets/manifest.json, available style presets, and optionally staged files.',
      inputSchema: z.strictObject({
        kind: AssetKindSchema.optional(),
        tag: TagSchema.optional(),
        prefix: z.string().min(1).optional(),
        includeStaged: z.boolean().default(false),
        stagingDir: z.string().min(1).default('.staging/art'),
      }),
      outputSchema: z.strictObject({
        assets: z.array(AssetManifestEntrySchema),
        presets: z.array(z.string()),
        stagedFiles: z.array(z.string()),
      }),
      errorCodes: ['INVALID_INPUT', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Read-only listing of manifest, presets, and optional staging directory.',
      handler: (input, ctx) => {
        const manifest = readAssetManifest(ctx.contentDir);
        const assets = manifest.assets.filter((a) => {
          if (input.kind && a.kind !== input.kind) return false;
          if (input.tag && !a.tags.includes(input.tag)) return false;
          if (input.prefix && !a.id.startsWith(input.prefix)) return false;
          return true;
        });

        const presets = listPresetFiles(ctx.contentDir).map((p) => basename(p, '.json'));
        const stagedFiles: string[] = [];
        if (input.includeStaged) {
          const stagingAbs = resolveInsideRepo(ctx.repoRoot, input.stagingDir);
          if (existsSync(stagingAbs)) {
            for (const f of readdirSync(stagingAbs).sort()) {
              if (!f.endsWith('.provenance.json')) {
                stagedFiles.push(toPosixRelPath(ctx.repoRoot, join(stagingAbs, f)));
              }
            }
          }
        }

        return { assets, presets, stagedFiles };
      },
    }),
  );

  // 8. art.inspect
  registry.register(
    defineTool({
      name: 'art.inspect',
      description:
        'Inspect an art asset by manifest id or repository path: returns manifest metadata, file size, sha256, PNG dimensions/colors, atlas frames, and provenance.',
      inputSchema: z
        .strictObject({
          id: AssetIdSchema.optional(),
          path: z.string().min(1).optional(),
        })
        .refine((v) => Boolean(v.id) !== Boolean(v.path), {
          message: 'Provide exactly one of "id" or "path"',
        }),
      outputSchema: z.strictObject({
        path: z.string(),
        exists: z.boolean(),
        bytes: z.number().int().min(0).optional(),
        sha256: z.string().optional(),
        manifestEntry: AssetManifestEntrySchema.nullable(),
        provenance: ProvenanceEntrySchema.nullable(),
        imageInfo: z
          .strictObject({
            width: z.number().int(),
            height: z.number().int(),
            uniqueColors: z.number().int(),
            sampleColors: z.array(z.string()),
            hasTransparency: z.boolean(),
          })
          .nullable(),
        atlasInfo: z
          .strictObject({
            id: z.string(),
            image: z.string(),
            frameNames: z.array(z.string()),
          })
          .nullable(),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Read-only asset inspection.',
      handler: (input, ctx) => {
        const manifest = readAssetManifest(ctx.contentDir);
        let manifestEntry: AssetManifestEntry | null = null;
        let targetRel: string;

        if (input.id) {
          const found = manifest.assets.find((a) => a.id === input.id);
          if (!found) {
            throw new ToolExecutionError('NOT_FOUND', `Asset "${input.id}" not found in manifest`, {
              path: 'id',
            });
          }
          manifestEntry = found;
          targetRel = found.path;
        } else {
          targetRel = input.path as string;
          manifestEntry = manifest.assets.find((a) => a.path === targetRel) ?? null;
        }

        const abs = resolveInsideRepo(ctx.repoRoot, targetRel);
        const rel = toPosixRelPath(ctx.repoRoot, abs);
        const exists = existsSync(abs);

        if (!exists) {
          return {
            path: rel,
            exists: false,
            manifestEntry,
            provenance: manifestEntry?.provenance ?? null,
            imageInfo: null,
            atlasInfo: null,
          };
        }

        const bytes = statSync(abs).size;
        const sha256 = sha256File(abs);
        const provenance = manifestEntry?.provenance ?? readProvenanceSidecar(abs);

        let imageInfo: {
          width: number;
          height: number;
          uniqueColors: number;
          sampleColors: string[];
          hasTransparency: boolean;
        } | null = null;

        let atlasInfo: {
          id: string;
          image: string;
          frameNames: string[];
        } | null = null;

        const ext = extname(abs).toLowerCase();
        if (ext === '.png') {
          try {
            const img = decodePng(new Uint8Array(readFileSync(abs)));
            const colors = new Set<string>();
            let hasTransparency = false;
            for (let i = 0; i < img.width * img.height; i++) {
              const idx = i * 4;
              if (img.data[idx + 3] < 255) {
                hasTransparency = true;
              }
              if (img.data[idx + 3] > 0) {
                colors.add(toHexColor(img.data[idx], img.data[idx + 1], img.data[idx + 2]));
              }
            }
            imageInfo = {
              width: img.width,
              height: img.height,
              uniqueColors: colors.size,
              sampleColors: [...colors].sort().slice(0, 16),
              hasTransparency,
            };
          } catch {
            imageInfo = null;
          }
        } else if (ext === '.json') {
          try {
            const raw = JSON.parse(readFileSync(abs, 'utf8')) as unknown;
            const parsed = SpriteAtlasSchema.safeParse(raw);
            if (parsed.success) {
              atlasInfo = {
                id: parsed.data.id,
                image: parsed.data.image,
                frameNames: Object.keys(parsed.data.frames).sort(),
              };
            }
          } catch {
            atlasInfo = null;
          }
        }

        return {
          path: rel,
          exists: true,
          bytes,
          sha256,
          manifestEntry,
          provenance,
          imageInfo,
          atlasInfo,
        };
      },
    }),
  );
}
