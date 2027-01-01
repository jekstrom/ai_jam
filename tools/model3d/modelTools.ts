/**
 * Generic 3D model tools backed by the Tripo v3 API and headless Blender.
 *
 * Flow: model3d.generate creates a Tripo task, model3d.status polls it and downloads the GLB
 * to .staging/models/<name>.glb with a provenance sidecar, model3d.render turns the GLB into
 * sprite frames under .staging/art/<name>/, and those frames go on through art.process,
 * art.check, art.pack and art.promote. See docs/MODELS3D.md.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { z } from 'zod';
import { AssetIdSchema, TagSchema } from '../../src/content/ids.ts';
import {
  AssetManifestEntrySchema,
  ProvenanceEntrySchema,
  type AssetManifestEntry,
  type ProvenanceEntry,
} from '../../src/content/schemas.ts';
import { defineTool, ToolExecutionError, type ToolRegistry } from '../core/index.ts';
import {
  appendAiLogRow,
  formatAiLogRow,
  readAssetManifest,
  readProvenanceSidecar,
  resolveInsideRepo,
  sha256Buffer,
  sha256File,
  sha256Text,
  toPosixRelPath,
  upsertAssetManifestEntry,
  writeAssetManifest,
  writeProvenanceSidecar,
} from '../assets/manifestOps.ts';
import { getTripoClient, TRIPO_BASE_URL, type TripoTaskData } from './tripoClient.ts';
import { BLENDER_SCRIPT_PATH, getBlenderRunner, requireBlender } from './blender.ts';
import { isGlb, summarizeGlb } from './glb.ts';

export const MODEL_STAGING_DIR = '.staging/models';
export const ART_STAGING_DIR = '.staging/art';

const NameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{0,63}$/, 'name must match ^[a-z][a-z0-9_-]{0,63}$');

const TaskIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,128}$/, 'taskId must contain only letters, digits, "_" and "-"');

export const MODEL_VERSIONS = [
  'v3.1-20260211',
  'v3.5-20261108',
  'v3.0-20250812',
  'P1-20260311',
  'P2-20260801',
] as const;
export type ModelVersion = (typeof MODEL_VERSIONS)[number];
export const DEFAULT_MODEL_VERSION: ModelVersion = 'v3.1-20260211';

const ENDPOINTS = {
  text_to_model: '/generation/text-to-model',
  image_to_model: '/generation/image-to-model',
  multiview_to_model: '/generation/multiview-to-model',
} as const;
export type GenerationMode = keyof typeof ENDPOINTS;

const ViewsSchema = z.strictObject({
  front: z.string().min(1),
  left: z.string().min(1).optional(),
  back: z.string().min(1).optional(),
  right: z.string().min(1).optional(),
});

export const GenerateInputSchema = z.strictObject({
  prompt: z.string().min(1).max(1024).optional(),
  negativePrompt: z.string().min(1).max(255).optional(),
  imagePath: z.string().min(1).optional(),
  views: ViewsSchema.optional(),
  name: NameSchema.optional(),
  modelVersion: z.enum(MODEL_VERSIONS).default(DEFAULT_MODEL_VERSION),
  texture: z.boolean().optional(),
  pbr: z.boolean().optional(),
  faceLimit: z.number().int().min(1).max(5_000_000).optional(),
  textureQuality: z.enum(['fast', 'standard', 'detailed', 'extreme']).optional(),
  geometryQuality: z.enum(['standard', 'detailed']).optional(),
  smartLowPoly: z.boolean().optional(),
  quad: z.boolean().optional(),
  autoSize: z.boolean().optional(),
  modelSeed: z.number().int().min(0).optional(),
  textureSeed: z.number().int().min(0).optional(),
  imageSeed: z.number().int().min(0).optional(),
  textureAlignment: z.enum(['original_image', 'geometry']).optional(),
  orientation: z.enum(['default', 'align_image']).optional(),
  overwrite: z.boolean().default(false),
  dryRun: z.boolean().default(false),
});
export type GenerateInput = z.infer<typeof GenerateInputSchema>;

export function generationMode(input: Pick<GenerateInput, 'prompt' | 'imagePath' | 'views'>): GenerationMode {
  const sources = [input.prompt !== undefined, input.imagePath !== undefined, input.views !== undefined].filter(Boolean).length;
  if (sources !== 1) {
    throw new ToolExecutionError('INVALID_INPUT', 'Pass exactly one of prompt (text_to_model), imagePath (image_to_model) or views (multiview_to_model).', {
      path: 'prompt',
    });
  }
  if (input.prompt !== undefined) return 'text_to_model';
  if (input.imagePath !== undefined) return 'image_to_model';
  return 'multiview_to_model';
}

function faceLimitRange(version: ModelVersion, quad: boolean | undefined, smartLowPoly: boolean | undefined, detailed: boolean): [number, number] {
  if (version === 'P1-20260311') return [50, 20_000];
  if (version === 'P2-20260801') return quad ? [48, 25_000] : [48, 50_000];
  if (smartLowPoly) return quad ? [500, 10_000] : [500, 20_000];
  if (quad) return [1, 150_000];
  if (version === 'v3.5-20261108') return [1, detailed ? 5_000_000 : 2_000_000];
  if (version === 'v3.1-20260211') return [1, detailed ? 2_000_000 : 1_500_000];
  return [1, detailed ? 2_000_000 : 1_000_000];
}

/** Checks option combinations that Tripo rejects for the chosen model version. */
export function checkModelOptions(input: GenerateInput, mode: GenerationMode): void {
  const v = input.modelVersion;
  const isP = v === 'P1-20260311' || v === 'P2-20260801';
  const fail = (path: string, message: string): never => {
    throw new ToolExecutionError('INVALID_INPUT', message, { path });
  };
  if (input.quad && !(v === 'v3.1-20260211' || v === 'v3.0-20250812' || v === 'P2-20260801')) {
    fail('quad', `quad is only supported on v3.1-20260211, v3.0-20250812 and P2-20260801, not ${v}`);
  }
  if (input.smartLowPoly && !(v === 'v3.1-20260211' || v === 'v3.0-20250812')) {
    fail('smartLowPoly', `smartLowPoly is only supported on v3.1-20260211 and v3.0-20250812, not ${v}`);
  }
  if (input.geometryQuality !== undefined && v === 'P1-20260311') {
    fail('geometryQuality', 'geometryQuality is not supported on P1-20260311');
  }
  if (input.negativePrompt !== undefined && mode !== 'text_to_model') {
    fail('negativePrompt', 'negativePrompt only applies to text_to_model (prompt)');
  }
  if (input.imageSeed !== undefined && mode !== 'text_to_model') {
    fail('imageSeed', 'imageSeed only applies to text_to_model (prompt)');
  }
  if ((input.textureAlignment !== undefined || input.orientation !== undefined) && mode === 'text_to_model') {
    fail(input.textureAlignment !== undefined ? 'textureAlignment' : 'orientation', 'textureAlignment and orientation only apply to image_to_model and multiview_to_model');
  }
  if (input.views) {
    const count = [input.views.front, input.views.left, input.views.back, input.views.right].filter((x) => x !== undefined).length;
    if (count < 2) fail('views', 'multiview_to_model needs the front view and at least one other view');
  }
  if (input.faceLimit !== undefined) {
    const [lo, hi] = faceLimitRange(v, input.quad, input.smartLowPoly, input.geometryQuality === 'detailed');
    if (input.faceLimit < lo || input.faceLimit > hi) {
      fail('faceLimit', `faceLimit must be between ${lo} and ${hi} for ${v}${input.quad ? ' with quad' : ''}${input.smartLowPoly ? ' with smartLowPoly' : ''}`);
    }
  }
  if (isP && input.textureQuality === 'extreme') {
    // Allowed by the API docs for the default texture model; nothing to reject here.
  }
}

/** Builds the JSON body for Tripo, with uploaded file tokens filled in by the caller. */
export function buildGenerationBody(
  input: GenerateInput,
  mode: GenerationMode,
  tokens: { image?: string; views?: Partial<Record<'front' | 'left' | 'back' | 'right', string>> } = {},
): Record<string, unknown> {
  const body: Record<string, unknown> = { model: input.modelVersion };
  if (mode === 'text_to_model') {
    body.prompt = input.prompt;
    if (input.negativePrompt !== undefined) body.negative_prompt = input.negativePrompt;
    if (input.imageSeed !== undefined) body.image_seed = input.imageSeed;
  } else if (mode === 'image_to_model') {
    body.input = tokens.image ?? `<file_token for ${input.imagePath ?? ''}>`;
  } else {
    const views = input.views!;
    const inputs: Array<Record<string, string>> = [];
    for (const key of ['front', 'left', 'back', 'right'] as const) {
      if (views[key] !== undefined) inputs.push({ [key]: tokens.views?.[key] ?? `<file_token for ${views[key]}>` });
    }
    body.inputs = inputs;
  }
  if (input.texture !== undefined) body.texture = input.texture;
  if (input.pbr !== undefined) body.pbr = input.pbr;
  if (input.faceLimit !== undefined) body.face_limit = input.faceLimit;
  if (input.textureQuality !== undefined) body.texture_quality = input.textureQuality;
  if (input.geometryQuality !== undefined) body.geometry_quality = input.geometryQuality;
  if (input.smartLowPoly !== undefined) body.smart_low_poly = input.smartLowPoly;
  if (input.quad !== undefined) body.quad = input.quad;
  if (input.autoSize !== undefined) body.auto_size = input.autoSize;
  if (input.modelSeed !== undefined) body.model_seed = input.modelSeed;
  if (input.textureSeed !== undefined) body.texture_seed = input.textureSeed;
  if (input.textureAlignment !== undefined) body.texture_alignment = input.textureAlignment;
  if (input.orientation !== undefined) body.orientation = input.orientation;
  return body;
}

export type TaskPhase = 'pending' | 'succeeded' | 'failed';

/** Maps a Tripo task status to the polling state: keep waiting, done, or stop with a failure. */
export function classifyTaskStatus(status: string): TaskPhase {
  const s = status.toLowerCase();
  if (s === 'success') return 'succeeded';
  if (s === 'failed' || s === 'cancelled' || s === 'canceled' || s === 'banned' || s === 'expired') return 'failed';
  return 'pending';
}

export function pickModelUrl(task: TripoTaskData): string | null {
  const out = task.output;
  if (!out) return null;
  for (const key of ['model_url', 'pbr_model_url', 'base_model_url'] as const) {
    const v = out[key];
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return null;
}

interface TaskRecord {
  schemaVersion: 1;
  taskId: string;
  name: string;
  mode: GenerationMode;
  modelVersion: string;
  endpoint: string;
  request: Record<string, unknown>;
  inputs: string[];
  promptHash?: string;
  seed?: number;
  createdAt: string;
}

const TaskRecordSchema = z.object({
  schemaVersion: z.literal(1),
  taskId: z.string(),
  name: z.string(),
  mode: z.enum(['text_to_model', 'image_to_model', 'multiview_to_model']),
  modelVersion: z.string(),
  endpoint: z.string(),
  request: z.record(z.string(), z.unknown()),
  inputs: z.array(z.string()),
  promptHash: z.string().optional(),
  seed: z.number().optional(),
  createdAt: z.string(),
});

function taskRecordPath(repoRoot: string, taskId: string): string {
  return join(repoRoot, MODEL_STAGING_DIR, 'tasks', `${taskId}.json`);
}

function readTaskRecord(repoRoot: string, taskId: string): TaskRecord | null {
  const p = taskRecordPath(repoRoot, taskId);
  if (!existsSync(p)) return null;
  try {
    const parsed = TaskRecordSchema.safeParse(JSON.parse(readFileSync(p, 'utf8')));
    return parsed.success ? (parsed.data as TaskRecord) : null;
  } catch {
    return null;
  }
}

function imageMime(path: string): string {
  const ext = extname(path).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  throw new ToolExecutionError('INVALID_INPUT', `Image "${path}" must be a .png, .jpg, .jpeg or .webp file`);
}

function defaultName(mode: GenerationMode, input: GenerateInput): string {
  if (mode === 'image_to_model' && input.imagePath) {
    const base = basename(input.imagePath, extname(input.imagePath)).toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^[^a-z]+/, '');
    if (base.length > 0) return base.slice(0, 64);
  }
  if (mode === 'multiview_to_model' && input.views) {
    const base = basename(input.views.front, extname(input.views.front)).toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^[^a-z]+/, '');
    if (base.length > 0) return base.slice(0, 64);
  }
  const hash = sha256Text(input.prompt ?? '').slice(0, 8);
  return `model_${hash}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

const GlbSummarySchema = z.strictObject({
  gltfVersion: z.string(),
  generator: z.string().nullable(),
  meshCount: z.number().int(),
  primitiveCount: z.number().int(),
  triangleCount: z.number().int(),
  vertexCount: z.number().int(),
  bounds: z
    .strictObject({
      min: z.tuple([z.number(), z.number(), z.number()]),
      max: z.tuple([z.number(), z.number(), z.number()]),
      size: z.tuple([z.number(), z.number(), z.number()]),
    })
    .nullable(),
  materials: z.array(
    z.strictObject({
      name: z.string().nullable(),
      alphaMode: z.string(),
      doubleSided: z.boolean(),
      baseColorFactor: z.array(z.number()).nullable(),
      metallicFactor: z.number().nullable(),
      roughnessFactor: z.number().nullable(),
      hasBaseColorTexture: z.boolean(),
      hasMetallicRoughnessTexture: z.boolean(),
      hasNormalTexture: z.boolean(),
    }),
  ),
  textureCount: z.number().int(),
  imageCount: z.number().int(),
  animations: z.array(z.strictObject({ name: z.string().nullable(), channels: z.number().int(), durationSeconds: z.number().nullable() })),
  skinCount: z.number().int(),
});

function resolveModelPath(repoRoot: string, input: { path?: string; name?: string }): { abs: string; rel: string } {
  if ((input.path === undefined) === (input.name === undefined)) {
    throw new ToolExecutionError('INVALID_INPUT', 'Pass exactly one of path or name.', { path: 'path' });
  }
  const rel = input.path ?? `${MODEL_STAGING_DIR}/${input.name}.glb`;
  const abs = resolveInsideRepo(repoRoot, rel);
  if (!existsSync(abs)) {
    throw new ToolExecutionError('NOT_FOUND', `Model file not found: ${rel}`, { path: input.path !== undefined ? 'path' : 'name' });
  }
  return { abs, rel: toPosixRelPath(repoRoot, abs) };
}

export function registerModel3dTools(registry: ToolRegistry): void {
  // 1. model3d.balance
  registry.register(
    defineTool({
      name: 'model3d.balance',
      description:
        'Read the Tripo account credit balance and frozen credits (GET /v3/account/balance). Requires TRIPO_API_KEY; returns MISSING_KEY when it is unset. Check it before generating.',
      inputSchema: z.strictObject({}),
      outputSchema: z.strictObject({
        balance: z.number(),
        frozen: z.number(),
        currency: z.string().nullable(),
        balanceUsd: z.string().nullable(),
        frozenUsd: z.string().nullable(),
      }),
      errorCodes: ['MISSING_KEY', 'NOT_FOUND', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Read-only balance query.',
      handler: async () => {
        const data = await getTripoClient().getBalance();
        return {
          balance: data.balance,
          frozen: typeof data.frozen === 'number' ? data.frozen : 0,
          currency: data.currency ?? null,
          balanceUsd: data.balance_amount ?? null,
          frozenUsd: data.frozen_amount ?? null,
        };
      },
    }),
  );

  // 2. model3d.generate
  registry.register(
    defineTool({
      name: 'model3d.generate',
      description:
        'Create a Tripo 3D generation task from a text prompt (text_to_model), one staging image such as an art.generate output (image_to_model), or front/left/back/right views (multiview_to_model). Returns the taskId; poll it with model3d.status. Requires TRIPO_API_KEY. A dry run validates the input and shows the request without calling Tripo or needing a key. Each real call spends credits.',
      inputSchema: GenerateInputSchema,
      outputSchema: z.strictObject({
        taskId: z.string().nullable(),
        mode: z.enum(['text_to_model', 'image_to_model', 'multiview_to_model']),
        name: z.string(),
        modelVersion: z.string(),
        endpoint: z.string(),
        request: z.record(z.string(), z.unknown()),
        uploads: z.array(z.string()),
        plannedModelPath: z.string(),
        taskRecordPath: z.string().nullable(),
        submitted: z.boolean(),
        provenance: ProvenanceEntrySchema,
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'ALREADY_EXISTS', 'VALIDATION_FAILED', 'MISSING_KEY', 'IO_ERROR'],
      sideEffect: 'generate',
      supportsDryRun: true,
      idempotency: 'non-idempotent',
      idempotencyNotes: 'Every real call creates a new Tripo task and spends credits, even with the same seeds.',
      deterministicSeedField: 'modelSeed',
      handler: async (input, ctx) => {
        const mode = generationMode(input);
        checkModelOptions(input, mode);
        const name = input.name ?? defaultName(mode, input);

        const imagePaths: string[] = [];
        if (mode === 'image_to_model') imagePaths.push(input.imagePath!);
        if (mode === 'multiview_to_model') {
          for (const key of ['front', 'left', 'back', 'right'] as const) {
            const p = input.views![key];
            if (p !== undefined) imagePaths.push(p);
          }
        }
        for (const p of imagePaths) {
          imageMime(p);
          const abs = resolveInsideRepo(ctx.repoRoot, p);
          if (!existsSync(abs)) throw new ToolExecutionError('NOT_FOUND', `Input image not found: ${p}`, { path: 'imagePath' });
          if (statSync(abs).size > 20 * 1024 * 1024) {
            throw new ToolExecutionError('INVALID_INPUT', `Input image ${p} is larger than the 20 MB Tripo upload limit`);
          }
        }

        const plannedModelAbs = resolveInsideRepo(ctx.repoRoot, `${MODEL_STAGING_DIR}/${name}.glb`);
        const plannedModelPath = toPosixRelPath(ctx.repoRoot, plannedModelAbs);
        if (!input.overwrite && existsSync(plannedModelAbs)) {
          throw new ToolExecutionError('ALREADY_EXISTS', `${plannedModelPath} already exists. Pick another name or pass overwrite: true.`, { path: 'name' });
        }
        const endpoint = `${TRIPO_BASE_URL}${ENDPOINTS[mode]}`;
        const promptHash = input.prompt !== undefined ? sha256Text(input.prompt) : undefined;
        const timestamp = new Date().toISOString();

        const makeProvenance = (taskId: string | null, outputs: string[]): ProvenanceEntry => ({
          schemaVersion: 1,
          timestamp,
          tool: 'model3d.generate',
          discipline: 'art',
          model: `tripo ${input.modelVersion}`,
          ...(promptHash ? { promptHash } : {}),
          ...(input.modelSeed !== undefined ? { seed: input.modelSeed } : {}),
          inputs: imagePaths,
          outputs,
          notes: `${input.dryRun ? 'dryRun preview of' : 'Created'} ${mode} task${taskId ? ` ${taskId}` : ''} for "${name}"`,
        });

        if (input.dryRun) {
          return {
            taskId: null,
            mode,
            name,
            modelVersion: input.modelVersion,
            endpoint,
            request: buildGenerationBody(input, mode),
            uploads: imagePaths,
            plannedModelPath,
            taskRecordPath: null,
            submitted: false,
            provenance: makeProvenance(null, [plannedModelPath]),
          };
        }

        const client = getTripoClient();
        const tokens: { image?: string; views?: Partial<Record<'front' | 'left' | 'back' | 'right', string>> } = {};
        if (mode === 'image_to_model') {
          const p = input.imagePath!;
          const up = await client.uploadFile(new Uint8Array(readFileSync(resolveInsideRepo(ctx.repoRoot, p))), basename(p), imageMime(p));
          tokens.image = up.file_token;
        } else if (mode === 'multiview_to_model') {
          tokens.views = {};
          for (const key of ['front', 'left', 'back', 'right'] as const) {
            const p = input.views![key];
            if (p === undefined) continue;
            const up = await client.uploadFile(new Uint8Array(readFileSync(resolveInsideRepo(ctx.repoRoot, p))), basename(p), imageMime(p));
            tokens.views[key] = up.file_token;
          }
        }
        const request = buildGenerationBody(input, mode, tokens);
        const created = await client.createTask(ENDPOINTS[mode], request);

        const record: TaskRecord = {
          schemaVersion: 1,
          taskId: created.task_id,
          name,
          mode,
          modelVersion: input.modelVersion,
          endpoint,
          request: buildGenerationBody(input, mode),
          inputs: imagePaths,
          ...(promptHash ? { promptHash } : {}),
          ...(input.modelSeed !== undefined ? { seed: input.modelSeed } : {}),
          createdAt: timestamp,
        };
        const recAbs = taskRecordPath(ctx.repoRoot, created.task_id);
        mkdirSync(dirname(recAbs), { recursive: true });
        writeFileSync(recAbs, JSON.stringify(record, null, 2) + '\n', 'utf8');

        return {
          taskId: created.task_id,
          mode,
          name,
          modelVersion: input.modelVersion,
          endpoint,
          request: record.request,
          uploads: imagePaths,
          plannedModelPath,
          taskRecordPath: toPosixRelPath(ctx.repoRoot, recAbs),
          submitted: true,
          provenance: makeProvenance(created.task_id, [plannedModelPath]),
        };
      },
    }),
  );

  // 3. model3d.status
  registry.register(
    defineTool({
      name: 'model3d.status',
      description:
        'Poll a Tripo task (GET /v3/tasks/{task_id}). With wait: true it keeps polling until the task succeeds, fails or timeoutSeconds pass. When the task has succeeded it downloads the GLB to .staging/models/<name>.glb and writes a provenance sidecar. Requires TRIPO_API_KEY. A dry run reports the planned paths without calling Tripo.',
      inputSchema: z.strictObject({
        taskId: TaskIdSchema,
        name: NameSchema.optional(),
        wait: z.boolean().default(false),
        timeoutSeconds: z.number().min(1).max(1800).default(300),
        pollIntervalSeconds: z.number().min(0.5).max(60).default(5),
        download: z.boolean().default(true),
        overwrite: z.boolean().default(false),
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        taskId: z.string(),
        status: z.string(),
        phase: z.enum(['pending', 'succeeded', 'failed']),
        progress: z.number().nullable(),
        polls: z.number().int().min(0),
        timedOut: z.boolean(),
        name: z.string(),
        modelPath: z.string().nullable(),
        provenancePath: z.string().nullable(),
        bytes: z.number().int().nullable(),
        sha256: z.string().nullable(),
        creditsConsumed: z.number().nullable(),
        errorCode: z.number().nullable(),
        errorMessage: z.string().nullable(),
        filesExpired: z.boolean().nullable(),
        written: z.boolean(),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'ALREADY_EXISTS', 'VALIDATION_FAILED', 'MISSING_KEY', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'conditionally-idempotent',
      idempotencyNotes: 'Polling is read-only on Tripo. Downloading again rewrites the same GLB; an existing file returns ALREADY_EXISTS unless overwrite: true.',
      handler: async (input, ctx) => {
        const record = readTaskRecord(ctx.repoRoot, input.taskId);
        const name = input.name ?? record?.name ?? `task_${input.taskId.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}`.replace(/^task_([^a-z])/, 'task_m$1');
        const modelAbs = resolveInsideRepo(ctx.repoRoot, `${MODEL_STAGING_DIR}/${name}.glb`);
        const modelRel = toPosixRelPath(ctx.repoRoot, modelAbs);

        if (input.dryRun) {
          return {
            taskId: input.taskId,
            status: 'unknown',
            phase: 'pending' as const,
            progress: null,
            polls: 0,
            timedOut: false,
            name,
            modelPath: modelRel,
            provenancePath: `${modelRel}.provenance.json`,
            bytes: null,
            sha256: null,
            creditsConsumed: null,
            errorCode: null,
            errorMessage: null,
            filesExpired: null,
            written: false,
          };
        }

        const client = getTripoClient();
        const deadline = Date.now() + input.timeoutSeconds * 1000;
        let polls = 0;
        let task = await client.getTask(input.taskId);
        polls++;
        let phase = classifyTaskStatus(task.status);
        while (input.wait && phase === 'pending' && Date.now() + input.pollIntervalSeconds * 1000 <= deadline) {
          await sleep(input.pollIntervalSeconds * 1000);
          task = await client.getTask(input.taskId);
          polls++;
          phase = classifyTaskStatus(task.status);
        }
        const timedOut = input.wait && phase === 'pending';

        let written = false;
        let bytes: number | null = null;
        let sha256: string | null = null;
        let provenancePath: string | null = null;
        let modelPath: string | null = null;

        if (phase === 'succeeded' && input.download) {
          if (task.files_expired) {
            throw new ToolExecutionError('NOT_FOUND', `Tripo task ${input.taskId} succeeded but its output files have expired (7-day retention).`, {
              details: { taskId: input.taskId },
            });
          }
          const url = pickModelUrl(task);
          if (!url) {
            throw new ToolExecutionError('IO_ERROR', `Tripo task ${input.taskId} succeeded but returned no model URL`, { details: { output: task.output ?? null } });
          }
          if (existsSync(modelAbs) && !input.overwrite) {
            throw new ToolExecutionError('ALREADY_EXISTS', `${modelRel} already exists. Pass overwrite: true to replace it, or a different name.`, { path: 'name' });
          }
          const data = await client.download(url);
          if (!isGlb(data)) {
            throw new ToolExecutionError('IO_ERROR', `The downloaded file for task ${input.taskId} is not a GLB (got ${data.length} bytes). If the task used quad output, Tripo returns FBX; generate without quad.`, {
              details: { bytes: data.length },
            });
          }
          mkdirSync(dirname(modelAbs), { recursive: true });
          writeFileSync(modelAbs, data);
          written = true;
          bytes = data.length;
          sha256 = sha256Buffer(data);
          modelPath = modelRel;
          const prov: ProvenanceEntry = {
            schemaVersion: 1,
            timestamp: new Date().toISOString(),
            tool: 'model3d.generate',
            discipline: 'art',
            model: `tripo ${record?.modelVersion ?? 'unknown'}`,
            ...(record?.promptHash ? { promptHash: record.promptHash } : {}),
            ...(record?.seed !== undefined ? { seed: record.seed } : {}),
            inputs: record?.inputs ?? [],
            outputs: [modelRel],
            notes: `Tripo ${record?.mode ?? task.type ?? 'generation'} task ${input.taskId}${task.credits_consumed !== undefined ? `, ${task.credits_consumed} credits` : ''}`,
          };
          provenancePath = toPosixRelPath(ctx.repoRoot, writeProvenanceSidecar(modelAbs, prov));
        }

        return {
          taskId: input.taskId,
          status: task.status,
          phase,
          progress: typeof task.progress === 'number' ? task.progress : null,
          polls,
          timedOut,
          name,
          modelPath,
          provenancePath,
          bytes,
          sha256,
          creditsConsumed: typeof task.credits_consumed === 'number' ? task.credits_consumed : null,
          errorCode: typeof task.error_code === 'number' ? task.error_code : null,
          errorMessage: typeof task.error_message === 'string' ? task.error_message : null,
          filesExpired: typeof task.files_expired === 'boolean' ? task.files_expired : null,
          written,
        };
      },
    }),
  );

  // 4. model3d.render
  registry.register(
    defineTool({
      name: 'model3d.render',
      description:
        'Render a GLB model into sprite frames with headless Blender: turntable angles, animation frames, or both. Writes .staging/art/<name>/frame_XX.png (and anim_XX.png) with provenance sidecars, ready for art.process, art.check and art.pack. Returns IO_ERROR with details.requirement "blender" when Blender is not installed.',
      inputSchema: z.strictObject({
        inputPath: z.string().min(1).optional(),
        modelName: NameSchema.optional(),
        name: NameSchema,
        mode: z.enum(['turntable', 'animation', 'both']).default('turntable'),
        angles: z.number().int().min(1).max(64).default(8),
        startAngle: z.number().min(-360).max(360).default(0),
        animationFrames: z.number().int().min(1).max(64).default(8),
        animationName: z.string().min(1).optional(),
        animationAngle: z.number().min(-360).max(360).default(0),
        camera: z.enum(['orthographic', 'perspective']).default('orthographic'),
        elevation: z.number().min(-89).max(89).default(25),
        focalLength: z.number().min(10).max(300).default(50),
        margin: z.number().min(1).max(3).default(1.1),
        resolution: z.number().int().min(16).max(2048).default(128),
        width: z.number().int().min(16).max(2048).optional(),
        height: z.number().int().min(16).max(2048).optional(),
        transparent: z.boolean().default(true),
        lighting: z.enum(['studio', 'flat', 'rim']).default('studio'),
        flatShading: z.boolean().default(false),
        outputDir: z.string().min(1).optional(),
        overwrite: z.boolean().default(false),
        timeoutSeconds: z.number().min(10).max(3600).default(600),
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        name: z.string(),
        inputPath: z.string(),
        outputDir: z.string(),
        mode: z.enum(['turntable', 'animation', 'both']),
        camera: z.enum(['orthographic', 'perspective']),
        width: z.number().int(),
        height: z.number().int(),
        blender: z.strictObject({ path: z.string(), version: z.string() }).nullable(),
        frames: z.array(
          z.strictObject({
            path: z.string(),
            kind: z.enum(['turntable', 'animation']),
            index: z.number().int(),
            azimuthDegrees: z.number().nullable(),
            animationFrame: z.number().nullable(),
            sha256: z.string().nullable(),
          }),
        ),
        animation: z.strictObject({ name: z.string(), start: z.number(), end: z.number(), available: z.array(z.string()) }).nullable(),
        written: z.boolean(),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'ALREADY_EXISTS', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'conditionally-idempotent',
      idempotencyNotes: 'The same model and settings render the same frames. Existing frames return ALREADY_EXISTS unless overwrite: true.',
      handler: async (input, ctx) => {
        const src = resolveModelPath(ctx.repoRoot, { path: input.inputPath, name: input.modelName });
        const head = new Uint8Array(readFileSync(src.abs).subarray(0, 12));
        if (!isGlb(head)) throw new ToolExecutionError('VALIDATION_FAILED', `${src.rel} is not a GLB file`, { path: 'inputPath' });
        const outAbs = resolveInsideRepo(ctx.repoRoot, input.outputDir ?? `${ART_STAGING_DIR}/${input.name}`);
        const outRel = toPosixRelPath(ctx.repoRoot, outAbs);
        const width = input.width ?? input.resolution;
        const height = input.height ?? input.resolution;

        const planned: Array<{ path: string; kind: 'turntable' | 'animation'; index: number; azimuthDegrees: number | null; animationFrame: number | null; sha256: string | null }> = [];
        if (input.mode !== 'animation') {
          for (let i = 0; i < input.angles; i++) {
            planned.push({
              path: `${outRel}/frame_${String(i).padStart(2, '0')}.png`,
              kind: 'turntable',
              index: i,
              azimuthDegrees: Math.round(((input.startAngle + (360 * i) / input.angles) % 360) * 1e4) / 1e4,
              animationFrame: null,
              sha256: null,
            });
          }
        }
        if (input.mode !== 'turntable') {
          for (let i = 0; i < input.animationFrames; i++) {
            planned.push({ path: `${outRel}/anim_${String(i).padStart(2, '0')}.png`, kind: 'animation', index: i, azimuthDegrees: null, animationFrame: null, sha256: null });
          }
        }

        const base = {
          name: input.name,
          inputPath: src.rel,
          outputDir: outRel,
          mode: input.mode,
          camera: input.camera,
          width,
          height,
        };

        if (input.dryRun) {
          return { ...base, blender: null, frames: planned, animation: null, written: false };
        }

        const existing = planned.filter((f) => existsSync(join(ctx.repoRoot, f.path)));
        if (existing.length > 0 && !input.overwrite) {
          throw new ToolExecutionError('ALREADY_EXISTS', `${existing[0].path} already exists. Pass overwrite: true to replace the frames, or use another name.`, {
            path: 'name',
            details: { existing: existing.map((f) => f.path) },
          });
        }

        const blender = await requireBlender();
        mkdirSync(outAbs, { recursive: true });
        const tmp = mkdtempSync(join(tmpdir(), 'model3d-render-'));
        try {
          const cfg = {
            input: src.abs,
            outputDir: outAbs,
            mode: input.mode,
            angles: input.angles,
            startAngle: input.startAngle,
            animationFrames: input.animationFrames,
            animationName: input.animationName ?? null,
            animationAngle: input.animationAngle,
            camera: input.camera,
            elevation: input.elevation,
            focalLength: input.focalLength,
            margin: input.margin,
            width,
            height,
            transparent: input.transparent,
            lighting: input.lighting,
            flatShading: input.flatShading,
          };
          const cfgPath = join(tmp, 'config.json');
          writeFileSync(cfgPath, JSON.stringify(cfg), 'utf8');
          const res = await getBlenderRunner()(
            blender.path,
            ['-b', '--factory-startup', '--python', BLENDER_SCRIPT_PATH, '--', cfgPath],
            input.timeoutSeconds * 1000,
          );
          const errLine = res.stdout.split('\n').find((l) => l.startsWith('MODEL3D_ERROR '));
          if (errLine) {
            const info = JSON.parse(errLine.slice('MODEL3D_ERROR '.length)) as { error: string; available?: string[] };
            throw new ToolExecutionError('VALIDATION_FAILED', `Blender could not render ${src.rel}: ${info.error}`, {
              details: info.available ? { availableAnimations: info.available } : {},
            });
          }
          const line = res.stdout.split('\n').find((l) => l.startsWith('MODEL3D_RESULT '));
          if (res.code !== 0 || !line) {
            throw new ToolExecutionError('IO_ERROR', `Blender render failed (exit ${res.code})`, {
              details: { stderr: res.stderr.slice(-1500), stdout: res.stdout.slice(-1500) },
            });
          }
          const summary = JSON.parse(line.slice('MODEL3D_RESULT '.length)) as {
            frames: Array<{ file: string; kind: 'turntable' | 'animation'; index: number; azimuthDegrees?: number; frame?: number }>;
            animation: { name: string; start: number; end: number; available: string[] } | null;
          };
          const srcProv = readProvenanceSidecar(src.abs);
          const frames = summary.frames.map((f) => {
            const abs = join(outAbs, f.file);
            if (!existsSync(abs)) throw new ToolExecutionError('IO_ERROR', `Blender did not write ${toPosixRelPath(ctx.repoRoot, abs)}`);
            const rel = toPosixRelPath(ctx.repoRoot, abs);
            const prov: ProvenanceEntry = {
              schemaVersion: 1,
              timestamp: new Date().toISOString(),
              tool: 'model3d.render',
              discipline: 'art',
              model: srcProv?.model ?? 'blender render',
              ...(srcProv?.promptHash ? { promptHash: srcProv.promptHash } : {}),
              ...(srcProv?.seed !== undefined ? { seed: srcProv.seed } : {}),
              inputs: [src.rel],
              outputs: [rel],
              notes: `Rendered with Blender ${blender.version} (${f.kind} ${f.index}, ${input.camera}, ${width}x${height}${input.flatShading ? ', flat shading' : ''})${srcProv?.notes ? ` | source: ${srcProv.notes}` : ''}`,
            };
            writeProvenanceSidecar(abs, prov);
            return {
              path: rel,
              kind: f.kind,
              index: f.index,
              azimuthDegrees: typeof f.azimuthDegrees === 'number' ? f.azimuthDegrees : null,
              animationFrame: typeof f.frame === 'number' ? f.frame : null,
              sha256: sha256File(abs),
            };
          });
          return { ...base, blender, frames, animation: summary.animation, written: true };
        } finally {
          rmSync(tmp, { recursive: true, force: true });
        }
      },
    }),
  );

  // 5. model3d.list
  registry.register(
    defineTool({
      name: 'model3d.list',
      description: 'List staged GLB models in .staging/models (or another staging directory) with size, sha256, triangle count and whether a provenance sidecar exists.',
      inputSchema: z.strictObject({
        stagingDir: z.string().min(1).default(MODEL_STAGING_DIR),
        prefix: z.string().optional(),
      }),
      outputSchema: z.strictObject({
        stagingDir: z.string(),
        models: z.array(
          z.strictObject({
            name: z.string(),
            path: z.string(),
            bytes: z.number().int(),
            sha256: z.string(),
            triangleCount: z.number().int().nullable(),
            animationCount: z.number().int().nullable(),
            hasProvenance: z.boolean(),
            modifiedAt: z.string(),
          }),
        ),
        tasks: z.array(z.strictObject({ taskId: z.string(), name: z.string(), mode: z.string(), modelVersion: z.string(), createdAt: z.string() })),
      }),
      errorCodes: ['INVALID_INPUT'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Read-only listing.',
      handler: (input, ctx) => {
        const dirAbs = resolveInsideRepo(ctx.repoRoot, input.stagingDir);
        const models = [];
        if (existsSync(dirAbs)) {
          for (const file of readdirSync(dirAbs).sort()) {
            if (!file.endsWith('.glb')) continue;
            const name = file.slice(0, -4);
            if (input.prefix !== undefined && !name.startsWith(input.prefix)) continue;
            const abs = join(dirAbs, file);
            const st = statSync(abs);
            if (!st.isFile()) continue;
            let triangleCount: number | null = null;
            let animationCount: number | null = null;
            try {
              const s = summarizeGlb(new Uint8Array(readFileSync(abs)));
              triangleCount = s.triangleCount;
              animationCount = s.animations.length;
            } catch {
              // Unreadable files are still listed, with null counts.
            }
            models.push({
              name,
              path: toPosixRelPath(ctx.repoRoot, abs),
              bytes: st.size,
              sha256: sha256File(abs),
              triangleCount,
              animationCount,
              hasProvenance: readProvenanceSidecar(abs) !== null,
              modifiedAt: st.mtime.toISOString(),
            });
          }
        }
        const tasks = [];
        const tasksDir = join(ctx.repoRoot, MODEL_STAGING_DIR, 'tasks');
        if (existsSync(tasksDir)) {
          for (const file of readdirSync(tasksDir).sort()) {
            if (!file.endsWith('.json')) continue;
            const rec = readTaskRecord(ctx.repoRoot, file.slice(0, -5));
            if (rec) tasks.push({ taskId: rec.taskId, name: rec.name, mode: rec.mode, modelVersion: rec.modelVersion, createdAt: rec.createdAt });
          }
        }
        return { stagingDir: toPosixRelPath(ctx.repoRoot, dirAbs), models, tasks };
      },
    }),
  );

  // 6. model3d.inspect
  registry.register(
    defineTool({
      name: 'model3d.inspect',
      description: 'Inspect a GLB model by staging name or path: triangle and vertex counts, world-space bounds, materials, textures, animations, skins, sha256 and provenance.',
      inputSchema: z.strictObject({
        path: z.string().min(1).optional(),
        name: NameSchema.optional(),
      }),
      outputSchema: z.strictObject({
        path: z.string(),
        bytes: z.number().int(),
        sha256: z.string(),
        summary: GlbSummarySchema,
        provenance: ProvenanceEntrySchema.nullable(),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Read-only inspection.',
      handler: (input, ctx) => {
        const m = resolveModelPath(ctx.repoRoot, input);
        const bytes = new Uint8Array(readFileSync(m.abs));
        return {
          path: m.rel,
          bytes: bytes.length,
          sha256: sha256Buffer(bytes),
          summary: summarizeGlb(bytes),
          provenance: readProvenanceSidecar(m.abs),
        };
      },
    }),
  );

  // 7. model3d.promote
  registry.register(
    defineTool({
      name: 'model3d.promote',
      description:
        'Copy a staged GLB into public/assets/models/ and register it in content/assets/manifest.json with kind "data", sha256 and provenance, and append an AI_LOG row. Only needed if a game loads 3D models at runtime; sprite frames go through art.promote instead.',
      inputSchema: z.strictObject({
        id: AssetIdSchema,
        sourcePath: z.string().min(1).optional(),
        name: NameSchema.optional(),
        targetPath: z.string().min(1).optional(),
        tags: z.array(TagSchema).optional(),
        overwrite: z.boolean().default(false),
        recordAiLog: z.boolean().default(true),
        aiLogReviewNote: z.string().default('Reviewed and promoted via model3d.promote'),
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
      idempotencyNotes: 'Idempotent when overwrite: true; returns ALREADY_EXISTS if the id exists and overwrite is false.',
      handler: (input, ctx) => {
        const src = resolveModelPath(ctx.repoRoot, { path: input.sourcePath, name: input.name });
        if (!isGlb(new Uint8Array(readFileSync(src.abs).subarray(0, 12)))) {
          throw new ToolExecutionError('VALIDATION_FAILED', `${src.rel} is not a GLB file`, { path: 'sourcePath' });
        }
        const targetAbs = resolveInsideRepo(ctx.repoRoot, input.targetPath ?? `public/assets/models/${input.id}.glb`);
        const targetRel = toPosixRelPath(ctx.repoRoot, targetAbs);
        const manifest = readAssetManifest(ctx.contentDir);
        const existing = manifest.assets.find((a) => a.id === input.id);
        const sidecar = readProvenanceSidecar(src.abs);
        const provenance = sidecar ? { ...sidecar, outputs: [targetRel] } : undefined;
        const entry: AssetManifestEntry = {
          id: input.id,
          kind: 'data',
          path: targetRel,
          sha256: sha256File(src.abs),
          tags: input.tags ?? (input.overwrite ? existing?.tags ?? [] : []),
          ...(provenance ? { provenance } : {}),
        };
        const { manifest: next, action } = upsertAssetManifestEntry(manifest, entry, input.overwrite);
        const aiLogRow =
          input.recordAiLog && provenance
            ? formatAiLogRow({
                discipline: provenance.discipline,
                toolAndModel: `${provenance.tool}${provenance.model ? ` (${provenance.model})` : ''}`,
                purpose: `Promoted 3D model ${entry.id} -> ${entry.path}`,
                review: input.aiLogReviewNote,
              })
            : undefined;
        let manifestPath = toPosixRelPath(ctx.repoRoot, join(ctx.contentDir, 'assets', 'manifest.json'));
        if (!input.dryRun) {
          mkdirSync(dirname(targetAbs), { recursive: true });
          if (src.abs !== targetAbs) copyFileSync(src.abs, targetAbs);
          manifestPath = toPosixRelPath(ctx.repoRoot, writeAssetManifest(ctx.contentDir, next));
          if (aiLogRow) appendAiLogRow(ctx.repoRoot, aiLogRow);
        }
        return { action, entry, manifestPath, ...(aiLogRow ? { aiLogRow } : {}), written: !input.dryRun };
      },
    }),
  );
}
