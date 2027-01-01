/**
 * Property tests for the 3D model pipeline (tools/model3d). Tripo is mocked through
 * setTripoClientOverride / setTripoFetchOverride, and Blender through the runner and finder
 * overrides, except for one real render that runs only when Blender is installed.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'vitest';
import * as fc from 'fast-check';
import { createDefaultToolContext, createDefaultToolRegistry } from '../tools/core/index.ts';
import {
  buildGenerationBody,
  checkModelOptions,
  classifyTaskStatus,
  GenerateInputSchema,
  generationMode,
  MODEL_VERSIONS,
} from '../tools/model3d/modelTools.ts';
import {
  HttpTripoClient,
  setTripoClientOverride,
  setTripoFetchOverride,
  type TripoClient,
  type TripoTaskData,
} from '../tools/model3d/tripoClient.ts';
import { setBlenderFinderOverride, setBlenderRunnerOverride, findBlender } from '../tools/model3d/blender.ts';
import { summarizeGlb } from '../tools/model3d/glb.ts';
import { decodePng } from '../tools/assets/index.ts';
import { check, checkAsync } from './support/params.ts';

const registry = createDefaultToolRegistry();
const tempDirs: string[] = [];

function sandbox(): ReturnType<typeof createDefaultToolContext> {
  const dir = mkdtempSync(join(tmpdir(), 'ai-jam-model3d-prop-'));
  tempDirs.push(dir);
  mkdirSync(join(dir, 'content', 'assets'), { recursive: true });
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'content', 'assets', 'manifest.json'), JSON.stringify({ schemaVersion: 1, assets: [] }, null, 2) + '\n');
  return createDefaultToolContext({ repoRoot: dir });
}

afterEach(() => {
  setTripoClientOverride(null);
  setTripoFetchOverride(null);
  setBlenderRunnerOverride(null);
  setBlenderFinderOverride(undefined);
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

/** Builds a minimal GLB with one triangle mesh, optional material and animation. */
function makeGlb(opts: { triangles: number; withMaterial?: boolean; animated?: boolean; scale?: number }): Uint8Array {
  const indices = opts.triangles * 3;
  const accessors: unknown[] = [
    { componentType: 5126, count: indices, type: 'VEC3', min: [-1, -2, -0.5], max: [1, 2, 0.5] },
    { componentType: 5123, count: indices, type: 'SCALAR' },
  ];
  const json: Record<string, unknown> = {
    asset: { version: '2.0', generator: 'test' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, scale: [opts.scale ?? 1, opts.scale ?? 1, opts.scale ?? 1] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, ...(opts.withMaterial ? { material: 0 } : {}) }] }],
    accessors,
  };
  if (opts.withMaterial) {
    json.materials = [{ name: 'gray', pbrMetallicRoughness: { baseColorFactor: [0.5, 0.5, 0.5, 1], metallicFactor: 0, roughnessFactor: 0.9 } }];
  }
  if (opts.animated) {
    accessors.push({ componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1.5] });
    json.animations = [{ name: 'spin', samplers: [{ input: 2, output: 0 }], channels: [{ sampler: 0, target: { node: 0, path: 'rotation' } }] }];
  }
  let text = JSON.stringify(json);
  while (text.length % 4 !== 0) text += ' ';
  const jsonBytes = new TextEncoder().encode(text);
  const total = 12 + 8 + jsonBytes.length;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonBytes.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  return out;
}

interface MockState {
  calls: string[];
  statuses: string[];
  glb: Uint8Array;
}

function mockClient(state: MockState): TripoClient {
  let poll = 0;
  return {
    async createTask(endpoint) {
      state.calls.push('create ' + endpoint);
      return { task_id: 'task-123' };
    },
    async uploadFile(_b, fileName) {
      state.calls.push('upload ' + fileName);
      return { file_token: 'file_' + fileName };
    },
    async getTask(taskId) {
      state.calls.push('get ' + taskId);
      const status = state.statuses[Math.min(poll, state.statuses.length - 1)];
      poll++;
      const data: TripoTaskData = { task_id: taskId, status, progress: status === 'success' ? 100 : 10, credits_consumed: 10 };
      if (status === 'success') data.output = { model_url: 'https://cdn.example.invalid/model.glb' };
      if (status === 'failed') { data.error_code = 20081; data.error_message = 'blocked'; }
      return data;
    },
    async getBalance() {
      state.calls.push('balance');
      return { balance: 100, frozen: 0, currency: 'USD', balance_amount: '1.00', frozen_amount: '0.00' };
    },
    async download(url) {
      state.calls.push('download ' + url);
      return state.glb;
    },
  };
}

const nameArb = fc.stringMatching(/^[a-z][a-z0-9_]{0,10}$/);
const promptArb = fc.string({ minLength: 1, maxLength: 40 }).filter((s) => s.trim().length > 0);

describe('model3d request schema properties', () => {
  it('accepts exactly one source and rejects none or several', async () => {
    await check('model3d.source', fc.property(promptArb, fc.boolean(), fc.boolean(), fc.boolean(), (prompt, p, i, v) => {
      const input: Record<string, unknown> = {};
      if (p) input.prompt = prompt;
      if (i) input.imagePath = '.staging/art/a.png';
      if (v) input.views = { front: 'a.png', left: 'b.png' };
      const parsed = GenerateInputSchema.safeParse(input);
      if (!parsed.success) return false;
      const count = [p, i, v].filter(Boolean).length;
      try {
        const mode = generationMode(parsed.data);
        return count === 1 && mode === (p ? 'text_to_model' : i ? 'image_to_model' : 'multiview_to_model');
      } catch (err) {
        return count !== 1 && (err as { code?: string }).code === 'INVALID_INPUT';
      }
    }));
  });

  it('rejects unknown keys, bad names and out-of-range values', async () => {
    await check('model3d.strict', fc.property(promptArb, fc.stringMatching(/^[a-zA-Z]{1,8}$/), (prompt, extra) => {
      fc.pre(!['prompt', 'name', 'dryRun', 'texture', 'pbr', 'overwrite'].includes(extra));
      if (GenerateInputSchema.safeParse({ prompt, [extra]: 1 }).success) return false;
      if (GenerateInputSchema.safeParse({ prompt, name: '../escape' }).success) return false;
      if (GenerateInputSchema.safeParse({ prompt, name: 'Bad Name' }).success) return false;
      if (GenerateInputSchema.safeParse({ prompt, faceLimit: 0 }).success) return false;
      if (GenerateInputSchema.safeParse({ prompt, modelVersion: 'v2.5-20250123' }).success) return false;
      return true;
    }));
  });

  it('the request body always names the model version and maps options to Tripo field names', async () => {
    await check('model3d.body', fc.property(
      promptArb,
      fc.constantFrom(...MODEL_VERSIONS),
      fc.option(fc.boolean(), { nil: undefined }),
      fc.option(fc.boolean(), { nil: undefined }),
      fc.option(fc.integer({ min: 0, max: 1_000_000 }), { nil: undefined }),
      (prompt, modelVersion, texture, pbr, modelSeed) => {
        const parsed = GenerateInputSchema.parse({
          prompt, modelVersion,
          ...(texture !== undefined ? { texture } : {}),
          ...(pbr !== undefined ? { pbr } : {}),
          ...(modelSeed !== undefined ? { modelSeed } : {}),
        });
        const body = buildGenerationBody(parsed, 'text_to_model');
        if (body.model !== modelVersion || body.prompt !== prompt) return false;
        if ((texture === undefined) !== (body.texture === undefined)) return false;
        if ((pbr === undefined) !== (body.pbr === undefined)) return false;
        if ((modelSeed === undefined) !== (body.model_seed === undefined)) return false;
        return !('type' in body) && !Object.keys(body).some((k) => /[A-Z]/.test(k));
      },
    ));
  });

  it('option checks reject combinations Tripo does not support for the model version', async () => {
    await check('model3d.optionChecks', fc.property(promptArb, fc.constantFrom(...MODEL_VERSIONS), fc.boolean(), (prompt, modelVersion, quad) => {
      const parsed = GenerateInputSchema.parse({ prompt, modelVersion, quad, smartLowPoly: true });
      const quadOk = ['v3.1-20260211', 'v3.0-20250812', 'P2-20260801'].includes(modelVersion);
      const lowPolyOk = ['v3.1-20260211', 'v3.0-20250812'].includes(modelVersion);
      let quadErr = false;
      try { checkModelOptions({ ...parsed, smartLowPoly: undefined }, 'text_to_model'); } catch { quadErr = true; }
      let lowErr = false;
      try { checkModelOptions({ ...parsed, quad: undefined }, 'text_to_model'); } catch { lowErr = true; }
      return quadErr === (quad && !quadOk) && lowErr === !lowPolyOk;
    }));
  });
});

describe('model3d polling state machine', () => {
  it('classifies every known status and treats unknown statuses as pending', async () => {
    await check('model3d.classify', fc.property(fc.string({ maxLength: 12 }), (s) => {
      const phase = classifyTaskStatus(s);
      const lower = s.toLowerCase();
      if (lower === 'success') return phase === 'succeeded';
      if (['failed', 'cancelled', 'canceled', 'banned', 'expired'].includes(lower)) return phase === 'failed';
      return phase === 'pending';
    }));
  });

  it('waiting polls until a terminal status, never past it, and downloads only on success', async () => {
    await checkAsync('model3d.wait', fc.asyncProperty(
      fc.array(fc.constantFrom('queued', 'running'), { maxLength: 4 }),
      fc.constantFrom('success', 'failed', 'cancelled'),
      nameArb,
      async (pending, terminal, name) => {
        const ctx = sandbox();
        const state: MockState = { calls: [], statuses: [...pending, terminal], glb: makeGlb({ triangles: 4 }) };
        setTripoClientOverride(mockClient(state));
        const r = await registry.invoke('model3d.status', { taskId: 'task-123', name, wait: true, pollIntervalSeconds: 0.5, timeoutSeconds: 60 }, ctx);
        if (!r.ok) return false;
        const d = r.data as { phase: string; polls: number; written: boolean; modelPath: string | null };
        if (d.polls !== pending.length + 1) return false;
        if (terminal === 'success') {
          return d.phase === 'succeeded' && d.written && d.modelPath === '.staging/models/' + name + '.glb'
            && existsSync(join(ctx.repoRoot, '.staging/models/' + name + '.glb.provenance.json'));
        }
        return d.phase === 'failed' && !d.written && !existsSync(join(ctx.repoRoot, '.staging/models', name + '.glb'));
      },
    ), { numRuns: 12 });
  });

  it('without wait it polls once and reports a pending task without downloading', async () => {
    await checkAsync('model3d.noWait', fc.asyncProperty(fc.constantFrom('queued', 'running'), async (status) => {
      const ctx = sandbox();
      const state: MockState = { calls: [], statuses: [status], glb: makeGlb({ triangles: 1 }) };
      setTripoClientOverride(mockClient(state));
      const r = await registry.invoke('model3d.status', { taskId: 'abc', name: 'pending_model' }, ctx);
      if (!r.ok) return false;
      const d = r.data as { phase: string; polls: number; written: boolean };
      return d.phase === 'pending' && d.polls === 1 && !d.written;
    }), { numRuns: 6 });
  });
});

describe('model3d keys, dry runs and path safety', () => {
  it('a missing TRIPO_API_KEY returns MISSING_KEY for balance, generate and status, while dry runs need no key', async () => {
    const saved = process.env.TRIPO_API_KEY;
    try {
      await checkAsync('model3d.missingKey', fc.asyncProperty(promptArb, nameArb, async (prompt, name) => {
        delete process.env.TRIPO_API_KEY;
        setTripoClientOverride(null);
        let networkCalls = 0;
        setTripoFetchOverride((async () => { networkCalls++; throw new Error('unexpected network'); }) as typeof fetch);
        const ctx = sandbox();
        const bal = await registry.invoke('model3d.balance', {}, ctx);
        const gen = await registry.invoke('model3d.generate', { prompt, name }, ctx);
        const st = await registry.invoke('model3d.status', { taskId: 'abc' }, ctx);
        const dry = await registry.invoke('model3d.generate', { prompt, name, dryRun: true }, ctx);
        const dryStatus = await registry.invoke('model3d.status', { taskId: 'abc', dryRun: true }, ctx);
        return [bal, gen, st].every((r) => !r.ok && r.error.code === 'MISSING_KEY') && dry.ok && dryStatus.ok && networkCalls === 0;
      }), { numRuns: 6 });
    } finally {
      if (saved !== undefined) process.env.TRIPO_API_KEY = saved;
    }
  });

  it('generate dry runs show the request, never call Tripo, and write nothing', async () => {
    await checkAsync('model3d.generateDry', fc.asyncProperty(promptArb, nameArb, fc.constantFrom(...MODEL_VERSIONS), async (prompt, name, modelVersion) => {
      const ctx = sandbox();
      const state: MockState = { calls: [], statuses: ['success'], glb: makeGlb({ triangles: 1 }) };
      setTripoClientOverride(mockClient(state));
      const r = await registry.invoke('model3d.generate', { prompt, name, modelVersion, dryRun: true }, ctx);
      if (!r.ok || r.dryRun !== true) return false;
      const d = r.data as { taskId: string | null; submitted: boolean; request: Record<string, unknown>; plannedModelPath: string };
      return d.taskId === null && !d.submitted && d.request.model === modelVersion && d.request.prompt === prompt
        && d.plannedModelPath === '.staging/models/' + name + '.glb' && state.calls.length === 0
        && !existsSync(join(ctx.repoRoot, '.staging'));
    }), { numRuns: 10 });
  });

  it('a real mocked generate uploads images for image_to_model and records the task under the root', async () => {
    await checkAsync('model3d.generateImage', fc.asyncProperty(nameArb, async (name) => {
      const ctx = sandbox();
      mkdirSync(join(ctx.repoRoot, '.staging', 'art'), { recursive: true });
      writeFileSync(join(ctx.repoRoot, '.staging', 'art', 'ref.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      const state: MockState = { calls: [], statuses: ['queued'], glb: makeGlb({ triangles: 1 }) };
      setTripoClientOverride(mockClient(state));
      const r = await registry.invoke('model3d.generate', { imagePath: '.staging/art/ref.png', name }, ctx);
      if (!r.ok) return false;
      const d = r.data as { taskId: string; mode: string; request: Record<string, unknown>; taskRecordPath: string };
      return d.taskId === 'task-123' && d.mode === 'image_to_model' && d.request.input === '<file_token for .staging/art/ref.png>'
        && state.calls.join('|') === 'upload ref.png|create /generation/image-to-model'
        && existsSync(join(ctx.repoRoot, d.taskRecordPath));
    }), { numRuns: 6 });
  });

  it('paths that escape the root are refused and nothing is written outside it', async () => {
    await checkAsync('model3d.pathSafety', fc.asyncProperty(
      fc.constantFrom('../outside.glb', '../../etc/passwd', '/etc/hostname', '.staging/../../outside.glb'),
      nameArb,
      async (bad, name) => {
        const parent = mkdtempSync(join(tmpdir(), 'ai-jam-model3d-parent-'));
        tempDirs.push(parent);
        const root = join(parent, 'root');
        mkdirSync(join(root, '.staging', 'models'), { recursive: true });
        writeFileSync(join(root, '.staging', 'models', 'ok.glb'), makeGlb({ triangles: 2 }));
        const ctx = createDefaultToolContext({ repoRoot: root });
        const before = readdirSync(parent).sort().join(',');
        const results = await Promise.all([
          registry.invoke('model3d.inspect', { path: bad }, ctx),
          registry.invoke('model3d.render', { inputPath: bad, name }, ctx),
          registry.invoke('model3d.render', { inputPath: '.staging/models/ok.glb', name, outputDir: '../escape', dryRun: true }, ctx),
          registry.invoke('model3d.promote', { id: 'm_' + name, sourcePath: bad, dryRun: true }, ctx),
          registry.invoke('model3d.generate', { imagePath: bad, name, dryRun: true }, ctx),
          registry.invoke('model3d.list', { stagingDir: '..' }, ctx),
        ]);
        const after = readdirSync(parent).sort().join(',');
        return before === after && results.every((r) => !r.ok && r.error.code === 'INVALID_INPUT');
      },
    ), { numRuns: 8 });
  });
});

describe('model3d GLB reading, listing and promotion', () => {
  it('inspect reports triangle counts, scaled bounds, materials and animations from any GLB', async () => {
    await checkAsync('model3d.inspect', fc.asyncProperty(
      fc.integer({ min: 1, max: 50 }),
      fc.boolean(),
      fc.boolean(),
      fc.integer({ min: 1, max: 5 }),
      async (triangles, withMaterial, animated, scale) => {
        const glb = makeGlb({ triangles, withMaterial, animated, scale });
        const s = summarizeGlb(glb);
        if (s.triangleCount !== triangles) return false;
        if (s.materials.length !== (withMaterial ? 1 : 0)) return false;
        if (s.animations.length !== (animated ? 1 : 0)) return false;
        if (animated && s.animations[0].durationSeconds !== 1.5) return false;
        const ctx = sandbox();
        mkdirSync(join(ctx.repoRoot, '.staging', 'models'), { recursive: true });
        writeFileSync(join(ctx.repoRoot, '.staging', 'models', 'm.glb'), glb);
        const r = await registry.invoke('model3d.inspect', { name: 'm' }, ctx);
        if (!r.ok) return false;
        const d = r.data as { summary: { triangleCount: number; bounds: { size: number[] } | null } };
        const list = await registry.invoke('model3d.list', {}, ctx);
        return d.summary.triangleCount === triangles && d.summary.bounds !== null
          && Math.abs(d.summary.bounds.size[1] - 4 * scale) < 1e-6
          && list.ok && (list.data as { models: unknown[] }).models.length === 1;
      },
    ), { numRuns: 12 });
  });

  it('inspect rejects files that are not GLB with VALIDATION_FAILED', async () => {
    await checkAsync('model3d.notGlb', fc.asyncProperty(fc.uint8Array({ maxLength: 200 }), async (junk) => {
      fc.pre(!(junk.length >= 4 && junk[0] === 0x67 && junk[1] === 0x6c && junk[2] === 0x54 && junk[3] === 0x46));
      const ctx = sandbox();
      mkdirSync(join(ctx.repoRoot, '.staging', 'models'), { recursive: true });
      writeFileSync(join(ctx.repoRoot, '.staging', 'models', 'bad.glb'), junk);
      const r = await registry.invoke('model3d.inspect', { name: 'bad' }, ctx);
      return !r.ok && r.error.code === 'VALIDATION_FAILED';
    }), { numRuns: 20 });
  });

  it('promote copies the GLB, registers a data entry with provenance, logs it, and refuses duplicates', async () => {
    await checkAsync('model3d.promote', fc.asyncProperty(nameArb, async (name) => {
      const ctx = sandbox();
      const state: MockState = { calls: [], statuses: ['success'], glb: makeGlb({ triangles: 3 }) };
      setTripoClientOverride(mockClient(state));
      const st = await registry.invoke('model3d.status', { taskId: 'task-123', name }, ctx);
      if (!st.ok) return false;
      const id = 'model_' + name;
      const dry = await registry.invoke('model3d.promote', { id, name, dryRun: true }, ctx);
      if (!dry.ok || existsSync(join(ctx.repoRoot, 'public'))) return false;
      const first = await registry.invoke('model3d.promote', { id, name }, ctx);
      if (!first.ok) return false;
      const entry = (first.data as { entry: { kind: string; path: string } }).entry;
      if (entry.kind !== 'data' || entry.path !== 'public/assets/models/' + id + '.glb') return false;
      if (!existsSync(join(ctx.repoRoot, entry.path))) return false;
      if (!readFileSync(join(ctx.repoRoot, 'docs', 'AI_LOG.md'), 'utf8').includes(id)) return false;
      const dup = await registry.invoke('model3d.promote', { id, name }, ctx);
      return !dup.ok && dup.error.code === 'ALREADY_EXISTS';
    }), { numRuns: 6 });
  });
});

describe('model3d.render with Blender', () => {
  it('returns IO_ERROR naming the blender requirement when Blender is not installed, and dry runs still work', async () => {
    await checkAsync('model3d.noBlender', fc.asyncProperty(nameArb, async (name) => {
      const ctx = sandbox();
      mkdirSync(join(ctx.repoRoot, '.staging', 'models'), { recursive: true });
      writeFileSync(join(ctx.repoRoot, '.staging', 'models', 'cube.glb'), makeGlb({ triangles: 12 }));
      setBlenderFinderOverride(() => null);
      const r = await registry.invoke('model3d.render', { modelName: 'cube', name }, ctx);
      const dry = await registry.invoke('model3d.render', { modelName: 'cube', name, angles: 4, dryRun: true }, ctx);
      if (r.ok || r.error.code !== 'IO_ERROR') return false;
      if ((r.error.details as { requirement?: string } | undefined)?.requirement !== 'blender') return false;
      return dry.ok && (dry.data as { frames: unknown[] }).frames.length === 4 && !existsSync(join(ctx.repoRoot, '.staging', 'art'));
    }), { numRuns: 6 });
  });

  it('renders turntable frames with real Blender when it is installed (skipped otherwise)', async (t) => {
    const blender = findBlender();
    if (!blender) {
      t.skip('Blender is not installed (checked BLENDER_PATH, PATH, ~/.local/opt/blender-* and /opt/blender-*), so the real render is skipped');
      return;
    }
    const ctx = sandbox();
    mkdirSync(join(ctx.repoRoot, '.staging', 'models'), { recursive: true });
    // Export a cube with Blender itself so the GLB has real buffers.
    const { execFileSync } = await import('node:child_process');
    const script = join(ctx.repoRoot, 'cube.py');
    writeFileSync(script, 'import bpy\nbpy.ops.wm.read_factory_settings(use_empty=True)\nbpy.ops.mesh.primitive_cube_add()\nbpy.ops.export_scene.gltf(filepath=bpy.path.abspath("//cube.glb"), export_format="GLB")\n');
    execFileSync(blender, ['-b', '--factory-startup', '--python', script], { cwd: ctx.repoRoot, stdio: 'ignore' });
    writeFileSync(join(ctx.repoRoot, '.staging', 'models', 'cube.glb'), readFileSync(join(ctx.repoRoot, 'cube.glb')));
    const r = await registry.invoke('model3d.render', { modelName: 'cube', name: 'cube_frames', angles: 4, resolution: 64, flatShading: true }, ctx);
    if (!r.ok) throw new Error(JSON.stringify(r));
    const frames = (r.data as { frames: Array<{ path: string }> }).frames;
    if (frames.length !== 4) throw new Error('expected 4 frames');
    for (const f of frames) {
      const img = decodePng(new Uint8Array(readFileSync(join(ctx.repoRoot, f.path))));
      if (img.width !== 64 || img.height !== 64) throw new Error('wrong frame size');
      let opaque = 0;
      let transparent = 0;
      for (let i = 3; i < img.data.length; i += 4) {
        if (img.data[i] > 0) opaque++;
        else transparent++;
      }
      if (opaque === 0 || transparent === 0) throw new Error('frame is empty or has no transparent background');
      if (!existsSync(join(ctx.repoRoot, f.path + '.provenance.json'))) throw new Error('missing provenance sidecar');
    }
    const again = await registry.invoke('model3d.render', { modelName: 'cube', name: 'cube_frames', angles: 4 }, ctx);
    if (again.ok || again.error.code !== 'ALREADY_EXISTS') throw new Error('expected ALREADY_EXISTS');
  }, 180_000);
});

describe('model3d HTTP client', () => {
  it('sends the key only in the Authorization header and maps API errors to tool error codes', async () => {
    await checkAsync('model3d.http', fc.asyncProperty(fc.constantFrom(400, 401, 404, 429, 500), async (status) => {
      const seen: Array<{ url: string; auth: string | null }> = [];
      const fake = (async (url: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        seen.push({ url: String(url), auth: headers.get('authorization') });
        return new Response(JSON.stringify({ code: status === 404 ? 2001 : 1004, message: 'x' }), { status });
      }) as typeof fetch;
      const client = new HttpTripoClient('test-key-value', fake);
      try {
        await client.getTask('abc');
        return false;
      } catch (err) {
        const code = (err as { code?: string }).code;
        const expected = status === 401 ? 'MISSING_KEY' : status === 404 ? 'NOT_FOUND' : status === 400 ? 'VALIDATION_FAILED' : 'IO_ERROR';
        const call = seen[0];
        return code === expected && call.auth === 'Bearer test-key-value' && !call.url.includes('test-key-value')
          && call.url === 'https://openapi.tripo3d.ai/v3/tasks/abc' && !JSON.stringify(err).includes('test-key-value')
          && !String((err as Error).message).includes('test-key-value');
      }
    }), { numRuns: 10 });
  });
});
