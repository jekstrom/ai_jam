import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { promisify } from 'node:util';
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
  loadAssetsModelsConfig,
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
} from './manifestOps.ts';
import { getAudioProvider } from './providers.ts';

const execFileAsync = promisify(execFile);

export type FfmpegRunner = (
  bin: string,
  args: readonly string[],
) => Promise<{ stdout: string; stderr: string }>;

let customFfmpegRunner: FfmpegRunner | null = null;

/** Test hook to mock ffmpeg/ffprobe execution without spawning subprocesses. */
export function setFfmpegRunnerOverride(runner: FfmpegRunner | null): void {
  customFfmpegRunner = runner;
}

async function runBin(bin: string, args: readonly string[]): Promise<{ stdout: string; stderr: string }> {
  if (customFfmpegRunner) {
    return customFfmpegRunner(bin, args);
  }
  try {
    const res = await execFileAsync(bin, [...args], { maxBuffer: 16 * 1024 * 1024 });
    return { stdout: String(res.stdout), stderr: String(res.stderr) };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ToolExecutionError('IO_ERROR', `${bin} failed: ${msg}`, {
      details: { bin, args: [...args] },
    });
  }
}

function extensionForAudioFormat(format: string, mimeType: string): string {
  if (format.startsWith('pcm') || mimeType.includes('wav')) return '.wav';
  if (mimeType.includes('ogg')) return '.ogg';
  return '.mp3';
}

export function buildAudioFilterChain(opts: {
  trimSilence: boolean;
  silenceThresholdDb: number;
  normalizeLoudness: boolean;
  targetLufs: number;
  truePeakDb: number;
  lra: number;
  fadeInSeconds: number;
  fadeOutSeconds: number;
  fadeOutStartSeconds?: number;
}): string[] {
  const filters: string[] = [];
  if (opts.trimSilence) {
    filters.push(
      `silenceremove=start_periods=1:start_duration=0:start_threshold=${opts.silenceThresholdDb}dB:stop_periods=1:stop_duration=0.05:stop_threshold=${opts.silenceThresholdDb}dB`,
    );
  }
  if (opts.normalizeLoudness) {
    filters.push(
      `loudnorm=I=${opts.targetLufs}:TP=${opts.truePeakDb}:LRA=${opts.lra}`,
    );
  }
  if (opts.fadeInSeconds > 0) {
    filters.push(`afade=t=in:st=0:d=${opts.fadeInSeconds}`);
  }
  if (opts.fadeOutSeconds > 0) {
    if (opts.fadeOutStartSeconds !== undefined) {
      filters.push(`afade=t=out:st=${opts.fadeOutStartSeconds}:d=${opts.fadeOutSeconds}`);
    } else {
      // No explicit start: fade out the last fadeOutSeconds by fading in on the reversed stream.
      filters.push('areverse', `afade=t=in:st=0:d=${opts.fadeOutSeconds}`, 'areverse');
    }
  }
  return filters;
}

export function registerAudioTools(registry: ToolRegistry): void {
  // 1. audio.generate
  registry.register(
    defineTool({
      name: 'audio.generate',
      description:
        'Generate staged SFX or music via the ElevenLabs HTTP API (requires ELEVENLABS_API_KEY env var; returns MISSING_KEY if unset) and record provenance.',
      inputSchema: z.strictObject({
        kind: z.enum(['sfx', 'music']),
        prompt: z.string().min(1).max(1000),
        durationSeconds: z.number().positive().max(300).optional(),
        promptInfluence: z.number().min(0).max(1).optional(),
        seed: z.number().int().optional(),
        outputFormat: z.string().min(1).optional(),
        name: z
          .string()
          .regex(/^[a-z][a-z0-9_-]*$/)
          .optional(),
        stagingDir: z.string().min(1).default('.staging/audio'),
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        kind: z.enum(['sfx', 'music']),
        provider: z.string(),
        endpoint: z.string(),
        promptHash: z.string(),
        outputPath: z.string(),
        provenancePath: z.string(),
        mimeType: z.string(),
        bytes: z.number().int().min(0),
        sha256: z.string().optional(),
        provenance: ProvenanceEntrySchema,
      }),
      errorCodes: ['INVALID_INPUT', 'MISSING_KEY', 'IO_ERROR'],
      sideEffect: 'generate',
      supportsDryRun: true,
      idempotency: 'non-idempotent',
      idempotencyNotes: 'Calls external ElevenLabs generation API; outputs vary per request.',
      deterministicSeedField: 'seed',
      handler: async (input, ctx) => {
        const modelsCfg = loadAssetsModelsConfig(ctx.repoRoot);
        const outputFormat = input.outputFormat ?? modelsCfg.audio.defaultOutputFormat;
        const endpoint =
          input.kind === 'sfx' ? modelsCfg.audio.sfxEndpoint : modelsCfg.audio.musicEndpoint;
        const promptHash = sha256Text(`${input.kind}:${input.prompt}`);
        const baseName = input.name ?? `${input.kind}_${promptHash.slice(0, 10)}`;
        const stagingRootAbs = resolveInsideRepo(ctx.repoRoot, input.stagingDir);
        const timestamp = new Date().toISOString();

        if (input.dryRun) {
          const ext = extensionForAudioFormat(outputFormat, 'audio/mpeg');
          const outAbs = join(stagingRootAbs, `${baseName}${ext}`);
          const relOut = toPosixRelPath(ctx.repoRoot, outAbs);
          const provenance: ProvenanceEntry = {
            schemaVersion: 1,
            timestamp,
            tool: 'audio.generate',
            discipline: 'audio',
            model: `elevenlabs:${input.kind}`,
            promptHash,
            ...(input.seed !== undefined ? { seed: input.seed } : {}),
            inputs: [],
            outputs: [relOut],
            notes: `dryRun preview for ElevenLabs ${input.kind}`,
          };
          return {
            kind: input.kind,
            provider: modelsCfg.audio.provider,
            endpoint,
            promptHash,
            outputPath: relOut,
            provenancePath: `${relOut}.provenance.json`,
            mimeType: 'audio/mpeg',
            bytes: 0,
            provenance,
          };
        }

        const provider = getAudioProvider();
        const gen = await provider.generate({
          kind: input.kind,
          prompt: input.prompt,
          durationSeconds: input.durationSeconds,
          promptInfluence: input.promptInfluence,
          outputFormat,
          baseUrl: modelsCfg.audio.baseUrl,
          sfxEndpoint: modelsCfg.audio.sfxEndpoint,
          musicEndpoint: modelsCfg.audio.musicEndpoint,
        });

        mkdirSync(stagingRootAbs, { recursive: true });
        const ext = extensionForAudioFormat(outputFormat, gen.mimeType);
        const outAbs = join(stagingRootAbs, `${baseName}${ext}`);
        writeFileSync(outAbs, gen.bytes);
        const relOut = toPosixRelPath(ctx.repoRoot, outAbs);

        const provenance: ProvenanceEntry = {
          schemaVersion: 1,
          timestamp,
          tool: 'audio.generate',
          discipline: 'audio',
          model: `${gen.provider}:${input.kind}`,
          promptHash,
          ...(input.seed !== undefined ? { seed: input.seed } : {}),
          inputs: [],
          outputs: [relOut],
          notes: `Generated ${input.kind} via ${gen.provider} (${gen.endpoint})`,
        };
        const provAbs = writeProvenanceSidecar(outAbs, provenance);

        return {
          kind: input.kind,
          provider: gen.provider,
          endpoint: gen.endpoint,
          promptHash,
          outputPath: relOut,
          provenancePath: toPosixRelPath(ctx.repoRoot, provAbs),
          mimeType: gen.mimeType,
          bytes: gen.bytes.length,
          sha256: sha256Buffer(gen.bytes),
          provenance,
        };
      },
    }),
  );

  // 2. audio.process
  registry.register(
    defineTool({
      name: 'audio.process',
      description:
        'Normalize loudness (EBU R128 loudnorm), trim silence, apply fades, and convert audio format (ogg/mp3/wav) using ffmpeg.',
      inputSchema: z.strictObject({
        inputPath: z.string().min(1),
        outputPath: z.string().min(1),
        format: z.enum(['ogg', 'mp3', 'wav']).default('ogg'),
        normalizeLoudness: z.boolean().default(true),
        targetLufs: z.number().min(-36).max(-5).default(-16),
        truePeakDb: z.number().min(-6).max(0).default(-1.5),
        lra: z.number().min(1).max(20).default(11),
        trimSilence: z.boolean().default(true),
        silenceThresholdDb: z.number().min(-90).max(-10).default(-45),
        fadeInSeconds: z.number().min(0).max(10).default(0),
        fadeOutSeconds: z.number().min(0).max(10).default(0),
        fadeOutStartSeconds: z.number().min(0).optional(),
        sampleRate: z.number().int().min(8000).max(96000).default(44100),
        channels: z.number().int().min(1).max(2).default(1),
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        inputPath: z.string(),
        outputPath: z.string(),
        format: z.enum(['ogg', 'mp3', 'wav']),
        ffmpegArgs: z.array(z.string()),
        bytes: z.number().int().min(0).optional(),
        sha256: z.string().optional(),
        written: z.boolean(),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes: 'Deterministic ffmpeg filter graph over the same input file.',
      handler: async (input, ctx) => {
        const inAbs = resolveInsideRepo(ctx.repoRoot, input.inputPath);
        const outAbs = resolveInsideRepo(ctx.repoRoot, input.outputPath);
        if (!existsSync(inAbs)) {
          throw new ToolExecutionError('NOT_FOUND', `Input audio file not found: ${input.inputPath}`, {
            path: 'inputPath',
          });
        }

        const filters = buildAudioFilterChain({
          trimSilence: input.trimSilence,
          silenceThresholdDb: input.silenceThresholdDb,
          normalizeLoudness: input.normalizeLoudness,
          targetLufs: input.targetLufs,
          truePeakDb: input.truePeakDb,
          lra: input.lra,
          fadeInSeconds: input.fadeInSeconds,
          fadeOutSeconds: input.fadeOutSeconds,
          fadeOutStartSeconds: input.fadeOutStartSeconds,
        });

        const codecArgs =
          input.format === 'ogg'
            ? ['-c:a', 'libvorbis', '-q:a', '5']
            : input.format === 'mp3'
              ? ['-c:a', 'libmp3lame', '-b:a', '128k']
              : ['-c:a', 'pcm_s16le'];

        const ffmpegArgs = [
          '-y',
          '-v',
          'error',
          '-i',
          inAbs,
          ...(filters.length > 0 ? ['-af', filters.join(',')] : []),
          '-ar',
          String(input.sampleRate),
          '-ac',
          String(input.channels),
          ...codecArgs,
          outAbs,
        ];

        let bytes: number | undefined;
        let sha256: string | undefined;

        if (!input.dryRun) {
          mkdirSync(dirname(outAbs), { recursive: true });
          await runBin('ffmpeg', ffmpegArgs);
          if (existsSync(outAbs)) {
            bytes = statSync(outAbs).size;
            sha256 = sha256File(outAbs);
          }

          const priorProv = readProvenanceSidecar(inAbs);
          const nextProv: ProvenanceEntry = {
            schemaVersion: 1,
            timestamp: new Date().toISOString(),
            tool: 'audio.process',
            discipline: 'audio',
            ...(priorProv?.model ? { model: priorProv.model } : {}),
            ...(priorProv?.promptHash ? { promptHash: priorProv.promptHash } : {}),
            ...(priorProv?.seed !== undefined ? { seed: priorProv.seed } : {}),
            inputs: [toPosixRelPath(ctx.repoRoot, inAbs)],
            outputs: [toPosixRelPath(ctx.repoRoot, outAbs)],
            notes: `Processed audio -> ${input.format} (${filters.join(', ') || 'copy'})`,
          };
          writeProvenanceSidecar(outAbs, nextProv);
        }

        return {
          inputPath: toPosixRelPath(ctx.repoRoot, inAbs),
          outputPath: toPosixRelPath(ctx.repoRoot, outAbs),
          format: input.format,
          ffmpegArgs,
          ...(bytes !== undefined ? { bytes } : {}),
          ...(sha256 ? { sha256 } : {}),
          written: !input.dryRun,
        };
      },
    }),
  );

  // 3. audio.promote
  registry.register(
    defineTool({
      name: 'audio.promote',
      description:
        'Promote an approved staged audio asset into public/assets/audio/, register it in content/assets/manifest.json with sha256 and provenance, and append an AI_LOG disclosure entry.',
      inputSchema: z.strictObject({
        id: AssetIdSchema,
        sourcePath: z.string().min(1),
        targetPath: z.string().min(1).optional(),
        tags: z.array(TagSchema).default([]),
        overwrite: z.boolean().default(false),
        provenance: ProvenanceEntrySchema.optional(),
        recordAiLog: z.boolean().default(true),
        aiLogReviewNote: z.string().default('Reviewed and promoted via audio.promote'),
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
          throw new ToolExecutionError('NOT_FOUND', `Staged audio file not found: ${input.sourcePath}`, {
            path: 'sourcePath',
          });
        }

        const ext = extname(srcAbs) || '.ogg';
        const safeFileName = input.id.replace(/[^a-z0-9_.-]/gi, '_') + ext;
        const targetRel = input.targetPath ?? `public/assets/audio/${safeFileName}`;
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

        const entry: AssetManifestEntry = {
          id: input.id,
          kind: 'audio',
          path: toPosixRelPath(ctx.repoRoot, targetAbs),
          sha256,
          tags: input.tags,
          ...(provenance ? { provenance } : {}),
        };

        const manifest = readAssetManifest(ctx.contentDir);
        const { manifest: nextManifest, action } = upsertAssetManifestEntry(
          manifest,
          entry,
          input.overwrite,
        );

        const aiLogRow =
          input.recordAiLog && provenance
            ? formatAiLogRow({
                discipline: 'audio',
                toolAndModel: `${provenance.tool}${provenance.model ? ` (${provenance.model})` : ''}`,
                purpose: `Promoted audio asset ${entry.id} -> ${entry.path}`,
                review: input.aiLogReviewNote,
              })
            : undefined;

        let manifestPath = toPosixRelPath(ctx.repoRoot, join(ctx.contentDir, 'assets', 'manifest.json'));
        if (!input.dryRun) {
          mkdirSync(dirname(targetAbs), { recursive: true });
          if (srcAbs !== targetAbs) {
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
}
