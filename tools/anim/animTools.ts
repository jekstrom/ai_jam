/**
 * Registry tools for 2D skeletal rigs and animation clips:
 * - rig.validate (read)
 * - rig.upsert (write, dryRun)
 * - rig.fromParts (write, dryRun)
 * - anim.list (read)
 * - anim.upsert (write, dryRun)
 * - rig.preview (write, dryRun)
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { ContentIdSchema } from '../../src/content/ids.ts';
import { SpriteAtlasSchema } from '../../src/assets/schemas.ts';
import { ClipSchema } from '../../src/anim/clipSchema.ts';
import { buildRigFromParts } from '../../src/anim/fromParts.ts';
import { RigPlayer } from '../../src/anim/player.ts';
import { PartsSidecarSchema, RigSchema, type RigDefinition } from '../../src/anim/rigSchema.ts';
import { compileClip, compileRig, type CompiledClip } from '../../src/anim/solver.ts';
import { validateClip, validateRig } from '../../src/anim/validate.ts';
import { defineTool, ToolExecutionError, type ToolRegistry } from '../core/index.ts';
import { formatCanonicalJson } from '../core/contentStore.ts';
import { countsFromIssues, enforceFailOnInvalid, failOnInvalidField, validationResultFields } from '../core/validation.ts';
import { clipFilePath, loadAnimSources, rigFilePath, writeClipFile, writeRigFile } from './store.ts';
import {
  loadAtlasFromFiles,
  renderClipsToWebm,
  renderContactSheetToPng,
  renderFrameToPng,
} from './preview.ts';

function resolveInsideRoot(root: string, targetPath: string, fieldName: string): string {
  const rootAbs = resolve(root);
  const full = isAbsolute(targetPath) ? resolve(targetPath) : resolve(rootAbs, targetPath);
  const rel = relative(rootAbs, full);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new ToolExecutionError('INVALID_INPUT', `Path "${targetPath}" escapes the workspace root`, {
      path: fieldName,
    });
  }
  return full;
}

const AnimIssueSchema = z.strictObject({
  code: z.string(),
  severity: z.enum(['error', 'warning']),
  message: z.string(),
  path: z.string().optional(),
  source: z.string().optional(),
});

function loadRigById(contentDir: string, rigId: string): { path: string; rig: RigDefinition } {
  const full = rigFilePath(contentDir, rigId);
  if (!existsSync(full)) {
    throw new ToolExecutionError('NOT_FOUND', `Rig "${rigId}" not found at content/rigs/${rigId}.rig.json`, {
      path: 'rigId',
    });
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(full, 'utf8'));
  } catch (err) {
    throw new ToolExecutionError('IO_ERROR', `Failed to parse rig JSON: ${err instanceof Error ? err.message : String(err)}`, {
      path: 'rigId',
    });
  }
  const parsed = RigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ToolExecutionError('VALIDATION_FAILED', `Rig "${rigId}" failed schema validation`, {
      path: 'rigId',
      details: { issues: parsed.error.issues },
    });
  }
  return { path: full, rig: parsed.data };
}

export function registerAnimTools(registry: ToolRegistry): void {
  // 1. rig.validate
  registry.register(
    defineTool({
      name: 'rig.validate',
      description: 'Validate one skeletal rig (and optionally its clips and sprite atlas) or all rigs under content/rigs.',
      inputSchema: z.strictObject({
        rigId: ContentIdSchema.optional(),
        path: z.string().min(1).optional(),
        atlasPath: z.string().min(1).optional(),
        includeClips: z.boolean().default(true),
        failOnInvalid: failOnInvalidField,
      }),
      outputSchema: z.strictObject({
        ...validationResultFields,
        valid: z.boolean(),
        rigsChecked: z.number().int().min(0),
        clipsChecked: z.number().int().min(0),
        issues: z.array(AnimIssueSchema),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Read-only structural and referential validation over rigs and clips.',
      handler: (input, ctx) => {
        const issues: Array<z.infer<typeof AnimIssueSchema>> = [];
        let rigsChecked = 0;
        let clipsChecked = 0;

        let atlas = undefined;
        if (input.atlasPath) {
          const atlasAbs = resolveInsideRoot(ctx.repoRoot, input.atlasPath, 'atlasPath');
          if (!existsSync(atlasAbs)) {
            throw new ToolExecutionError('NOT_FOUND', `Atlas file not found: ${input.atlasPath}`, {
              path: 'atlasPath',
            });
          }
          atlas = SpriteAtlasSchema.parse(JSON.parse(readFileSync(atlasAbs, 'utf8')));
        }

        const rigMap = new Map<string, RigDefinition>();
        const checkRawRig = (source: string, data: unknown): void => {
          rigsChecked++;
          const parsed = RigSchema.safeParse(data);
          if (!parsed.success) {
            for (const i of parsed.error.issues) {
              issues.push({
                code: 'SCHEMA_ERROR',
                severity: 'error',
                message: i.message,
                path: i.path.join('.') || '$',
                source,
              });
            }
            return;
          }
          rigMap.set(parsed.data.id, parsed.data);
          const rep = validateRig(parsed.data, { source, atlas });
          issues.push(...rep.issues);
        };

        if (input.path) {
          const abs = resolveInsideRoot(ctx.repoRoot, input.path, 'path');
          if (!existsSync(abs)) {
            throw new ToolExecutionError('NOT_FOUND', `Rig file not found: ${input.path}`, { path: 'path' });
          }
          checkRawRig(input.path, JSON.parse(readFileSync(abs, 'utf8')));
        } else if (input.rigId) {
          const full = rigFilePath(ctx.contentDir, input.rigId);
          if (!existsSync(full)) {
            throw new ToolExecutionError('NOT_FOUND', `Rig "${input.rigId}" not found`, { path: 'rigId' });
          }
          checkRawRig(`rigs/${input.rigId}.rig.json`, JSON.parse(readFileSync(full, 'utf8')));
        } else {
          const sources = loadAnimSources(ctx.contentDir);
          for (const r of sources.rigs) checkRawRig(r.source, r.data);
        }

        if (input.includeClips) {
          const sources = loadAnimSources(ctx.contentDir);
          for (const rawClip of sources.clips) {
            const parsed = ClipSchema.safeParse(rawClip.data);
            if (!parsed.success) {
              if (!input.rigId && !input.path) {
                clipsChecked++;
                for (const i of parsed.error.issues) {
                  issues.push({
                    code: 'SCHEMA_ERROR',
                    severity: 'error',
                    message: i.message,
                    path: i.path.join('.') || '$',
                    source: rawClip.source,
                  });
                }
              }
              continue;
            }
            const targetRig = rigMap.get(parsed.data.rigId);
            if (!targetRig) {
              if (!input.rigId && !input.path) {
                clipsChecked++;
                issues.push({
                  code: 'UNKNOWN_RIG',
                  severity: 'error',
                  message: `Clip "${parsed.data.id}" references unknown rig "${parsed.data.rigId}"`,
                  path: 'rigId',
                  source: rawClip.source,
                });
              }
              continue;
            }
            clipsChecked++;
            const rep = validateClip(parsed.data, targetRig, { source: rawClip.source });
            issues.push(...rep.issues);
          }
        }

        const counts = countsFromIssues(issues);
        enforceFailOnInvalid('rig.validate', input.failOnInvalid, counts, issues);
        return { ...counts, valid: counts.passed, rigsChecked, clipsChecked, issues };
      },
    }),
  );

  // 2. rig.upsert
  registry.register(
    defineTool({
      name: 'rig.upsert',
      description: 'Validate and write a 2D skeletal rig to content/rigs/<id>.rig.json. Supports dryRun.',
      inputSchema: z.strictObject({
        rig: RigSchema,
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        id: ContentIdSchema,
        path: z.string(),
        written: z.boolean(),
        boneCount: z.number().int().min(1),
        slotCount: z.number().int().min(0),
        issues: z.array(AnimIssueSchema),
        formatted: z.string(),
      }),
      errorCodes: ['INVALID_INPUT', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes: 'Writing the same rig produces canonical byte-identical JSON.',
      handler: (input, ctx) => {
        const rep = validateRig(input.rig);
        if (!rep.valid) {
          throw new ToolExecutionError('VALIDATION_FAILED', `Rig "${input.rig.id}" failed validation`, {
            details: { issues: rep.issues },
          });
        }
        const relPath = `content/rigs/${input.rig.id}.rig.json`;
        const formatted = formatCanonicalJson(input.rig);
        if (!input.dryRun) {
          writeRigFile(ctx.contentDir, input.rig);
        }
        return {
          id: input.rig.id,
          path: relPath,
          written: !input.dryRun,
          boneCount: input.rig.bones.length,
          slotCount: input.rig.slots.length,
          issues: rep.issues,
          formatted,
        };
      },
    }),
  );

  // 3. rig.fromParts
  registry.register(
    defineTool({
      name: 'rig.fromParts',
      description: 'Build or update a 2D skeletal rig from an Art Director parts sidecar (e.g. warrior.parts.json). Supports dryRun.',
      inputSchema: z
        .strictObject({
          sidecarPath: z.string().min(1).optional(),
          sidecar: PartsSidecarSchema.optional(),
          mergeExisting: z.boolean().default(true),
          dryRun: z.boolean().default(false),
        })
        .refine((v) => (v.sidecarPath !== undefined) !== (v.sidecar !== undefined), {
          message: 'Pass exactly one of "sidecarPath" or "sidecar"',
        }),
      outputSchema: z.strictObject({
        id: ContentIdSchema,
        path: z.string(),
        written: z.boolean(),
        boneCount: z.number().int().min(1),
        slotCount: z.number().int().min(0),
        socketCount: z.number().int().min(0),
        constraintCount: z.number().int().min(0),
        rig: RigSchema,
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes: 'Deterministic conversion from sidecar JSON to canonical rig JSON.',
      handler: (input, ctx) => {
        let sidecarData = input.sidecar;
        if (input.sidecarPath) {
          const abs = resolveInsideRoot(ctx.repoRoot, input.sidecarPath, 'sidecarPath');
          if (!existsSync(abs)) {
            throw new ToolExecutionError('NOT_FOUND', `Sidecar not found: ${input.sidecarPath}`, {
              path: 'sidecarPath',
            });
          }
          const raw = JSON.parse(readFileSync(abs, 'utf8')) as unknown;
          const parsed = PartsSidecarSchema.safeParse(raw);
          if (!parsed.success) {
            throw new ToolExecutionError('VALIDATION_FAILED', 'Parts sidecar failed schema validation', {
              path: 'sidecarPath',
              details: { issues: parsed.error.issues },
            });
          }
          sidecarData = parsed.data;
        }
        const sidecar = sidecarData!;
        let existing: RigDefinition | undefined;
        if (input.mergeExisting) {
          const existingPath = rigFilePath(ctx.contentDir, sidecar.characterId);
          if (existsSync(existingPath)) {
            const parsed = RigSchema.safeParse(JSON.parse(readFileSync(existingPath, 'utf8')));
            if (parsed.success) existing = parsed.data;
          }
        }
        const rig = buildRigFromParts(sidecar, existing);
        const rep = validateRig(rig);
        if (!rep.valid) {
          throw new ToolExecutionError('VALIDATION_FAILED', `Generated rig "${rig.id}" failed validation`, {
            details: { issues: rep.issues },
          });
        }
        if (!input.dryRun) {
          writeRigFile(ctx.contentDir, rig);
        }
        return {
          id: rig.id,
          path: `content/rigs/${rig.id}.rig.json`,
          written: !input.dryRun,
          boneCount: rig.bones.length,
          slotCount: rig.slots.length,
          socketCount: Object.keys(rig.sockets).length,
          constraintCount: rig.constraints.length,
          rig,
        };
      },
    }),
  );

  // 4. anim.list
  registry.register(
    defineTool({
      name: 'anim.list',
      description: 'List skeletal rigs and animation clips under content/rigs and content/anims.',
      inputSchema: z.strictObject({
        rigId: ContentIdSchema.optional(),
      }),
      outputSchema: z.strictObject({
        rigs: z.array(
          z.strictObject({
            id: ContentIdSchema,
            source: z.string(),
            boneCount: z.number().int().min(0),
            slotCount: z.number().int().min(0),
            skins: z.array(z.string()),
            clips: z.array(
              z.strictObject({
                id: ContentIdSchema,
                source: z.string(),
                duration: z.number().positive(),
                loop: z.boolean(),
                eventCount: z.number().int().min(0),
              }),
            ),
          }),
        ),
      }),
      errorCodes: ['INVALID_INPUT', 'IO_ERROR'],
      sideEffect: 'read',
      supportsDryRun: false,
      idempotency: 'idempotent',
      idempotencyNotes: 'Read-only directory listing.',
      handler: (input, ctx) => {
        const sources = loadAnimSources(ctx.contentDir);
        const clipsByRig = new Map<
          string,
          Array<{ id: z.infer<typeof ContentIdSchema>; source: string; duration: number; loop: boolean; eventCount: number }>
        >();
        for (const c of sources.clips) {
          const parsed = ClipSchema.safeParse(c.data);
          if (!parsed.success) continue;
          const list = clipsByRig.get(parsed.data.rigId) ?? [];
          list.push({
            id: parsed.data.id,
            source: c.source,
            duration: parsed.data.duration,
            loop: parsed.data.loop,
            eventCount: parsed.data.events.length,
          });
          clipsByRig.set(parsed.data.rigId, list);
        }

        const rigs = [];
        for (const r of sources.rigs) {
          const parsed = RigSchema.safeParse(r.data);
          if (!parsed.success) continue;
          if (input.rigId && parsed.data.id !== input.rigId) continue;
          rigs.push({
            id: parsed.data.id,
            source: r.source,
            boneCount: parsed.data.bones.length,
            slotCount: parsed.data.slots.length,
            skins: Object.keys(parsed.data.skins).sort(),
            clips: (clipsByRig.get(parsed.data.id) ?? []).sort((a, b) => a.id.localeCompare(b.id)),
          });
        }
        return { rigs };
      },
    }),
  );

  // 5. anim.upsert
  registry.register(
    defineTool({
      name: 'anim.upsert',
      description: 'Validate an animation clip against its rig and write content/anims/<rigId>/<clip>.anim.json. Supports dryRun.',
      inputSchema: z.strictObject({
        clip: ClipSchema,
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        id: ContentIdSchema,
        rigId: ContentIdSchema,
        path: z.string(),
        written: z.boolean(),
        duration: z.number().positive(),
        eventCount: z.number().int().min(0),
        issues: z.array(AnimIssueSchema),
        formatted: z.string(),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes: 'Writing the same clip produces canonical byte-identical JSON.',
      handler: (input, ctx) => {
        const { rig } = loadRigById(ctx.contentDir, input.clip.rigId);
        const rep = validateClip(input.clip, rig);
        if (!rep.valid) {
          throw new ToolExecutionError(
            'VALIDATION_FAILED',
            `Clip "${input.clip.rigId}/${input.clip.id}" failed validation`,
            { details: { issues: rep.issues } },
          );
        }
        const relPath = `content/anims/${input.clip.rigId}/${input.clip.id}.anim.json`;
        const formatted = formatCanonicalJson(input.clip);
        if (!input.dryRun) {
          writeClipFile(ctx.contentDir, input.clip);
        }
        return {
          id: input.clip.id,
          rigId: input.clip.rigId,
          path: relPath,
          written: !input.dryRun,
          duration: input.clip.duration,
          eventCount: input.clip.events.length,
          issues: rep.issues,
          formatted,
        };
      },
    }),
  );

  // 6. rig.preview
  registry.register(
    defineTool({
      name: 'rig.preview',
      description: 'Render a rig frame to PNG, a contact sheet to PNG, or one or more clips in sequence to WebM headlessly. Supports dryRun.',
      inputSchema: z.strictObject({
        rigId: ContentIdSchema,
        mode: z.enum(['frame', 'webm', 'contactSheet']).default('frame'),
        clips: z.array(ContentIdSchema).min(1).default([ContentIdSchema.parse('idle')]),
        time: z.number().min(0).finite().default(0),
        skin: z.string().min(1).optional(),
        width: z.number().int().min(64).max(1920).default(960),
        height: z.number().int().min(64).max(1080).default(540),
        fps: z.number().int().min(10).max(60).default(30),
        repeatsPerLoopClip: z.number().int().min(1).max(10).default(2),
        scale: z.number().positive().finite().default(0.62),
        atlasJsonPath: z.string().min(1).optional(),
        atlasPngPath: z.string().min(1).optional(),
        outputPath: z.string().min(1),
        dryRun: z.boolean().default(false),
      }),
      outputSchema: z.strictObject({
        rigId: ContentIdSchema,
        mode: z.enum(['frame', 'webm', 'contactSheet']),
        outputPath: z.string(),
        width: z.number().int().min(1),
        height: z.number().int().min(1),
        clips: z.array(z.string()),
        frames: z.number().int().min(0),
        durationSeconds: z.number().min(0),
        bytes: z.number().int().min(0),
        written: z.boolean(),
      }),
      errorCodes: ['INVALID_INPUT', 'NOT_FOUND', 'VALIDATION_FAILED', 'IO_ERROR'],
      sideEffect: 'write',
      supportsDryRun: true,
      idempotency: 'idempotent',
      idempotencyNotes: 'Deterministic headless software rasterization matching the game renderer.',
      handler: (input, ctx) => {
        const resolvePath = (p: string, field: string): string => resolveInsideRoot(ctx.repoRoot, p, field);

        const { rig } = loadRigById(ctx.contentDir, input.rigId);
        const compiledRig = compileRig(rig);
        const compiledClips: CompiledClip[] = [];

        for (const clipId of input.clips) {
          const cPath = clipFilePath(ctx.contentDir, input.rigId, clipId);
          if (!existsSync(cPath)) {
            throw new ToolExecutionError('NOT_FOUND', `Clip "${input.rigId}/${clipId}" not found`, {
              path: 'clips',
            });
          }
          const parsed = ClipSchema.parse(JSON.parse(readFileSync(cPath, 'utf8')));
          compiledClips.push(compileClip(parsed, rig, compiledRig));
        }

        const atlasId = rig.atlasId ?? `${rig.id}_parts_atlas`;
        let defaultAtlasJson = join('public', 'assets', 'art', `${atlasId}.json`);
        const manifestFile = join(ctx.contentDir, 'assets', 'manifest.json');
        if (!input.atlasJsonPath && existsSync(manifestFile)) {
          const mf = JSON.parse(readFileSync(manifestFile, 'utf8')) as { assets?: Array<{ id: string; path: string }> };
          const found = mf.assets?.find((a) => a.id === atlasId);
          if (found) defaultAtlasJson = found.path;
        }
        const atlasJsonAbs = resolvePath(input.atlasJsonPath ?? defaultAtlasJson, 'atlasJsonPath');
        if (!existsSync(atlasJsonAbs)) {
          throw new ToolExecutionError('NOT_FOUND', `Atlas JSON not found: ${input.atlasJsonPath ?? defaultAtlasJson}`, {
            path: 'atlasJsonPath',
          });
        }
        const parsedAtlasJson = SpriteAtlasSchema.parse(JSON.parse(readFileSync(atlasJsonAbs, 'utf8')));
        const imageFromAtlas = join(dirname(atlasJsonAbs), parsedAtlasJson.image);
        const defaultAtlasPng = existsSync(imageFromAtlas) ? imageFromAtlas : atlasJsonAbs.replace(/\.json$/i, '.png');
        const atlasPngAbs = input.atlasPngPath
          ? resolvePath(input.atlasPngPath, 'atlasPngPath')
          : existsSync(defaultAtlasPng)
            ? defaultAtlasPng
            : join(dirname(atlasJsonAbs), `${atlasId}.png`);
        if (!existsSync(atlasPngAbs)) {
          throw new ToolExecutionError('NOT_FOUND', `Atlas PNG not found: ${input.atlasPngPath ?? defaultAtlasPng}`, {
            path: 'atlasPngPath',
          });
        }

        const outAbs = resolvePath(input.outputPath, 'outputPath');

        if (input.dryRun) {
          return {
            rigId: input.rigId,
            mode: input.mode,
            outputPath: input.outputPath,
            width: input.width,
            height: input.height,
            clips: input.clips,
            frames: input.mode === 'frame' ? 1 : 0,
            durationSeconds: 0,
            bytes: 0,
            written: false,
          };
        }

        const loadedAtlas = loadAtlasFromFiles(atlasJsonAbs, atlasPngAbs);
        const player = new RigPlayer(compiledRig, compiledClips);
        if (input.skin) {
          if (!player.setSkin(input.skin)) {
            throw new ToolExecutionError('NOT_FOUND', `Skin "${input.skin}" not found on rig "${input.rigId}"`, {
              path: 'skin',
            });
          }
        }

        if (input.mode === 'frame') {
          player.play(input.clips[0], 0);
          player.seek(input.time);
          const { bytes } = renderFrameToPng(player, loadedAtlas, outAbs, {
            width: input.width,
            height: input.height,
            originX: Math.round(input.width * 0.5),
            originY: Math.round(input.height * 0.52),
            scale: input.scale,
            label: `${input.rigId}  ${input.clips[0]}  ${input.time.toFixed(2)}S`,
          });
          return {
            rigId: input.rigId,
            mode: 'frame' as const,
            outputPath: input.outputPath,
            width: input.width,
            height: input.height,
            clips: input.clips,
            frames: 1,
            durationSeconds: 0,
            bytes,
            written: true,
          };
        }

        if (input.mode === 'contactSheet') {
          const poses: Array<{ clipId: string; time: number; label: string }> = [];
          for (const clip of compiledClips) {
            const fractions = [0.0, 0.35, 0.7];
            for (const f of fractions) {
              const t = Number((clip.duration * f).toFixed(2));
              poses.push({ clipId: clip.id, time: t, label: `${clip.id} ${t.toFixed(2)}S` });
            }
          }
          const cellW = Math.max(240, Math.round(input.width / 3));
          const cellH = Math.max(200, Math.round(input.height / 2));
          const { width, height, bytes } = renderContactSheetToPng(player, loadedAtlas, poses, outAbs, {
            cellWidth: cellW,
            cellHeight: cellH,
            columns: 3,
            scale: input.scale * (cellH / input.height),
          });
          return {
            rigId: input.rigId,
            mode: 'contactSheet' as const,
            outputPath: input.outputPath,
            width,
            height,
            clips: input.clips,
            frames: poses.length,
            durationSeconds: 0,
            bytes,
            written: true,
          };
        }

        const { frames, durationSeconds, bytes } = renderClipsToWebm(player, loadedAtlas, input.clips, outAbs, {
          width: input.width,
          height: input.height,
          fps: input.fps,
          scale: input.scale,
          repeatsPerLoopClip: input.repeatsPerLoopClip,
        });
        return {
          rigId: input.rigId,
          mode: 'webm' as const,
          outputPath: input.outputPath,
          width: input.width,
          height: input.height,
          clips: input.clips,
          frames,
          durationSeconds,
          bytes,
          written: true,
        };
      },
    }),
  );
}
