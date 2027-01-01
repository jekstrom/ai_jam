/** Property tests for choosing Gemini or OpenAI, with all provider network calls mocked. */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { createDefaultToolContext, createDefaultToolRegistry } from '../tools/core/index.ts';
import {
  LlmModelsConfigSchema,
  readLlmConfig,
  resolveRoute,
  resolveTextRoute,
  RoutingError,
  runFallbackChain,
  type AiProvider,
  type RequestPreview,
} from '../tools/llm/routing.ts';
import { loadConfig } from '../tools/llm/cli.ts';
import { AssetsModelsConfigSchema, loadAssetsModelsConfig } from '../tools/assets/manifestOps.ts';
import { createBlankImage, encodePng } from '../tools/assets/png.ts';
import type { ProvenanceEntry } from '../src/content/schemas.ts';
import { check, checkAsync } from './support/params.ts';

const repo = resolve(import.meta.dirname, '..');
const registry = createDefaultToolRegistry();
const providerArb = fc.constantFrom<AiProvider>('gemini', 'openai');
const text = fc.stringMatching(/^[a-zA-Z0-9 ]{1,30}$/).filter((s) => s.trim().length > 0);
const idArb = fc.stringMatching(/^[a-z][a-z0-9]{2,10}$/).map((s) => 'custom-' + s);
const secretArb = fc.stringMatching(/^[a-zA-Z0-9]{8,24}$/).map((s) => 'testsecret_' + s);
const NL = String.fromCharCode(10);

interface Call {
  url: string;
  body: Record<string, unknown>;
  headers: Headers;
}

interface Harness {
  dir: string;
  ctx: ReturnType<typeof createDefaultToolContext>;
  calls: Call[];
  failFirst: number;
  failStatus: number;
  png: Uint8Array;
}

function other(p: AiProvider): AiProvider {
  return p === 'gemini' ? 'openai' : 'gemini';
}

function providerOfUrl(url: string): AiProvider {
  if (url.startsWith('https://api.openai.com/')) return 'openai';
  if (url.startsWith('https://generativelanguage.googleapis.com/')) return 'gemini';
  throw new Error('Unexpected URL ' + url);
}

function modelOf(call: Call): string {
  if (typeof call.body.model === 'string') return call.body.model;
  return decodeURIComponent(new URL(call.url).pathname.split('/models/')[1].replace(':generateContent', ''));
}

function label(p: AiProvider, model: string): string {
  return (p === 'openai' ? 'OpenAI' : 'Gemini') + ' (' + model + ')';
}

function snapshot(dir: string, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(join(dir, prefix))) {
    const rel = prefix ? prefix + '/' + name : name;
    if (statSync(join(dir, rel)).isDirectory()) Object.assign(out, snapshot(dir, rel));
    else out[rel] = readFileSync(join(dir, rel)).toString('base64');
  }
  return out;
}

async function harness(
  run: (h: Harness) => Promise<void>,
  keys: { gemini?: string; openai?: string } = { gemini: 'testsecret_gemini', openai: 'testsecret_openai' },
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'aijam-providers-'));
  const savedFetch = globalThis.fetch;
  const saved = { GEMINI_API_KEY: process.env.GEMINI_API_KEY, OPENAI_API_KEY: process.env.OPENAI_API_KEY };
  try {
    cpSync(join(repo, 'content'), join(dir, 'content'), { recursive: true });
    mkdirSync(join(dir, 'tools/assets'), { recursive: true });
    cpSync(join(repo, 'tools/assets/models.json'), join(dir, 'tools/assets/models.json'));
    for (const [name, value] of [['GEMINI_API_KEY', keys.gemini], ['OPENAI_API_KEY', keys.openai]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    const image = createBlankImage(2, 2);
    image.data.fill(255);
    const h: Harness = { dir, ctx: createDefaultToolContext({ repoRoot: dir }), calls: [], failFirst: 0, failStatus: 503, png: encodePng(image) };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const call: Call = {
        url,
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        headers: new Headers(init?.headers),
      };
      h.calls.push(call);
      const provider = providerOfUrl(url);
      if (h.calls.length <= h.failFirst) {
        const secret = provider === 'openai' ? process.env.OPENAI_API_KEY : process.env.GEMINI_API_KEY;
        return new Response(JSON.stringify({ error: { message: 'unavailable ' + (secret ?? '') } }), { status: h.failStatus });
      }
      const entry = { schemaVersion: 1, id: 'neutral_provider_item', kind: 'item', name: 'Neutral item', tags: [], stats: {}, effects: [], refs: [] };
      const base64 = Buffer.from(h.png).toString('base64');
      if (provider === 'openai') {
        if (url.includes('/images/')) return Response.json({ data: [{ b64_json: base64 }] });
        const toolsArr = Array.isArray(call.body.tools) ? call.body.tools : [];
        const hasImgTool = toolsArr.some((t) => t && typeof t === 'object' && (t as Record<string, unknown>).type === 'image_generation');
        if (hasImgTool) {
          return Response.json({
            model: String(call.body.model),
            status: 'completed',
            output: [
              { type: 'image_generation_call', status: 'completed', result: base64, revised_prompt: 'astra planned prompt' },
              { type: 'message', content: [{ type: 'output_text', text: '' }] },
            ],
          });
        }
        const answer = call.body.text ? JSON.stringify({ entries: [entry] }) : 'neutral answer';
        return Response.json({
          model: String(call.body.model),
          status: 'completed',
          output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: answer }] }],
        });
      }
      const generation = call.body.generationConfig as Record<string, unknown> | undefined;
      const part = generation?.responseModalities
        ? { inlineData: { mimeType: 'image/png', data: base64 } }
        : { text: generation?.responseSchema ? JSON.stringify([entry]) : 'neutral answer' };
      return Response.json({ candidates: [{ content: { parts: [part] } }] });
    }) as typeof fetch;
    await run(h);
  } finally {
    globalThis.fetch = savedFetch;
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

function data<T>(r: Awaited<ReturnType<typeof registry.invoke>>): T {
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.data as T;
}

const tools = ['llm.generate', 'content.draft', 'art.generate'] as const;
type ToolName = (typeof tools)[number];

function inputFor(tool: ToolName, selection: Record<string, unknown>, prompt = 'gray circle'): Record<string, unknown> {
  if (tool === 'llm.generate') return { ...selection, prompt };
  if (tool === 'content.draft') return { ...selection, count: 1, kind: 'item', brief: prompt };
  return { ...selection, presetId: 'test_style', assetClass: 'icon', slots: { subject: prompt }, seed: 3 };
}

describe('AI provider properties', () => {
  it('parses valid model configs and rejects unknown providers, unknown keys and cross-provider fallback lists', async () => {
    await checkAsync('providers.config', fc.asyncProperty(
      providerArb, idArb, idArb, idArb, fc.constantFrom('provider', 'unknown', 'cross', 'key'),
      async (provider, model, fallback, alternate, mutation) => {
        const dir = mkdtempSync(join(tmpdir(), 'aijam-provider-config-'));
        try {
          const heavy = { provider, model, fallbackModels: [fallback] };
          const alternateProviders = { [other(provider)]: { provider: other(provider), model: 'other-' + alternate } };
          const textCfg = { heavy, alternateProviders };
          const imgCfg = { image: heavy, alternateProviders, audio: { provider: 'elevenlabs' } };
          const parsedText = LlmModelsConfigSchema.parse(textCfg);
          const parsedImg = AssetsModelsConfigSchema.parse(imgCfg);
          expect(parsedText.heavy.provider).toBe(provider);
          expect(parsedText.heavy.fallbackModels).toEqual([fallback]);
          expect(parsedImg.image.provider).toBe(provider);
          const chain = [...new Set([model, fallback])].map((m) => ({ provider, model: m }));
          expect(resolveTextRoute(parsedText).chain).toEqual(provider === 'openai' ? chain : chain.slice(0, 1));
          expect(resolveTextRoute({ ...parsedText, heavy: { ...parsedText.heavy, enableFallbacks: true } }).chain).toEqual(chain);

          mkdirSync(join(dir, 'tools/assets'), { recursive: true });
          writeFileSync(join(dir, 'llm.json'), JSON.stringify(textCfg));
          writeFileSync(join(dir, 'tools/assets/models.json'), JSON.stringify(imgCfg));
          expect(loadConfig(join(dir, 'llm.json')).heavy.model).toBe(model);
          expect(loadAssetsModelsConfig(dir).image.model).toBe(model);

          const foreign = other(provider) === 'gemini' ? 'gemini-' + alternate : 'gpt-' + alternate;
          const bad: Record<string, unknown> =
            mutation === 'provider' ? { ...heavy, provider: 'unknown-provider' }
            : mutation === 'unknown' ? { ...heavy, unrecognised: true }
            : mutation === 'cross' ? { ...heavy, fallbackModels: [foreign] }
            : { ...heavy };
          const badAlternate = mutation === 'key'
            ? { [other(provider)]: { provider, model: 'other-' + alternate } }
            : alternateProviders;
          const invalidText = { heavy: bad, alternateProviders: badAlternate };
          const invalidImg = { image: bad, alternateProviders: badAlternate, audio: { provider: 'elevenlabs' } };
          expect(LlmModelsConfigSchema.safeParse(invalidText).success).toBe(false);
          expect(AssetsModelsConfigSchema.safeParse(invalidImg).success).toBe(false);
          writeFileSync(join(dir, 'llm.json'), JSON.stringify(invalidText));
          writeFileSync(join(dir, 'tools/assets/models.json'), JSON.stringify(invalidImg));
          expect(() => readLlmConfig(join(dir, 'llm.json'))).toThrow(RoutingError);
          expect(() => loadAssetsModelsConfig(dir)).toThrow();
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    ), { numRuns: 40 });
  });

  it('selects the requested provider or the configured default, and only crosses providers when configured', async () => {
    await check('providers.selection', fc.property(
      providerArb,
      fc.option(providerArb, { nil: undefined }),
      fc.array(idArb, { maxLength: 4 }),
      fc.option(idArb, { nil: undefined }),
      fc.boolean(),
      fc.boolean(),
      (defaultProvider, requested, fallbacks, override, cross, small) => {
        const alternate = other(defaultProvider);
        const cfg = LlmModelsConfigSchema.parse({
          heavy: {
            provider: defaultProvider,
            model: 'default-model',
            enableFallbacks: true,
            fallbackModels: fallbacks,
            ...(cross ? { crossProviderFallbacks: [{ provider: alternate, model: 'alternate-model' }] } : {}),
          },
          alternateProviders: {
            [alternate]: {
              provider: alternate,
              model: 'alternate-model',
              fallbackModels: fallbacks.map((f) => 'a-' + f),
              small: { provider: alternate, model: 'alternate-small' },
            },
          },
        });
        const role = small && requested === alternate ? 'small' : 'heavy';
        const route = resolveTextRoute(cfg, { provider: requested, model: override, role });
        const chosen = requested ?? defaultProvider;
        expect(route.provider).toBe(chosen);
        if (override !== undefined) {
          expect(route.chain).toEqual([{ provider: chosen, model: override }]);
        } else if (role === 'small') {
          expect(route.chain).toEqual([{ provider: alternate, model: 'alternate-small' }]);
        } else {
          const own = chosen === defaultProvider ? ['default-model', ...fallbacks] : ['alternate-model', ...fallbacks.map((f) => 'a-' + f)];
          expect(route.chain.filter((t) => t.provider === chosen).map((t) => t.model)).toEqual([...new Set(own)]);
          const switched = route.chain.filter((t) => t.provider !== chosen);
          expect(switched).toEqual(cross && chosen === defaultProvider ? [{ provider: alternate, model: 'alternate-model' }] : []);
        }
        const foreign = alternate === 'gemini' ? 'gemini-example' : 'gpt-example';
        expect(() => resolveRoute(cfg.heavy, cfg.alternateProviders, { provider: defaultProvider, model: foreign })).toThrow(RoutingError);
        expect(resolveRoute(cfg.heavy, cfg.alternateProviders, { model: foreign }).provider).toBe(alternate);
      },
    ));
  });

  it('sends each generation tool to the selected provider and records provider and model', async () => {
    await harness(async (h) => {
      await checkAsync('providers.generate', fc.asyncProperty(
        fc.option(providerArb, { nil: undefined }),
        fc.constantFrom(...tools),
        text,
        fc.option(idArb, { nil: undefined }),
        fc.boolean(),
        async (requested, tool, prompt, override, small) => {
          h.calls.length = 0;
          const chosen = requested ?? 'gemini';
          const useSmall = small && chosen === 'openai' && tool !== 'art.generate' && override === undefined;
          const selection = {
            ...(requested ? { provider: requested } : {}),
            ...(override ? { model: override } : {}),
            ...(useSmall ? { role: 'small' } : {}),
          };
          const result = data<{ provider: AiProvider; model: string; provenance?: ProvenanceEntry; drafts?: { path: string | null }[]; stagedFiles?: { provenancePath: string; path: string }[] }>(
            await registry.invoke(tool, inputFor(tool, selection, prompt), h.ctx),
          );
          const cfgText = readLlmConfig();
          const configuredText = chosen === 'gemini' ? cfgText.heavy.model : cfgText.alternateProviders!.openai!.model;
          const cfgImage = loadAssetsModelsConfig(h.dir);
          const configuredImage = chosen === 'gemini' ? cfgImage.image.model : cfgImage.alternateProviders!.openai!.model;
          const expectedModel = override ?? (useSmall ? cfgText.alternateProviders!.openai!.small!.model : tool === 'art.generate' ? configuredImage : configuredText);
          expect(h.calls).toHaveLength(1);
          const call = h.calls[0];
          expect(providerOfUrl(call.url)).toBe(chosen);
          expect(modelOf(call)).toBe(expectedModel);
          expect(result.provider).toBe(chosen);
          expect(result.model).toBe(expectedModel);
          if (chosen === 'openai') {
            expect(call.headers.get('authorization')).toBe('Bearer ' + process.env.OPENAI_API_KEY);
            expect(call.url).not.toContain(process.env.OPENAI_API_KEY!);
          }
          let provenance: ProvenanceEntry;
          let log: string;
          if (tool === 'content.draft') {
            const path = result.drafts?.[0]?.path;
            expect(path).toBeTruthy();
            provenance = (JSON.parse(readFileSync(join(h.dir, path!), 'utf8')) as { provenance: ProvenanceEntry }).provenance;
            rmSync(join(h.dir, 'content/_drafts'), { recursive: true, force: true });
            log = readFileSync(join(h.dir, 'docs/AI_LOG.md'), 'utf8').trim().split(NL).pop()!;
          } else if (tool === 'art.generate') {
            const staged = result.stagedFiles![0];
            provenance = JSON.parse(readFileSync(join(h.dir, staged.provenancePath), 'utf8')) as ProvenanceEntry;
            const processed = await registry.invoke('art.process', {
              inputPath: staged.path, outputPath: '.staging/art/processed.png', presetId: 'test_style', assetClass: 'icon',
            }, h.ctx);
            data(processed);
            const processedProv = JSON.parse(readFileSync(join(h.dir, '.staging/art/processed.png.provenance.json'), 'utf8')) as ProvenanceEntry;
            expect(processedProv.provider).toBe(chosen);
            expect(processedProv.model).toBe(expectedModel);
            log = data<{ aiLogRow: string }>(
              await registry.invoke('art.promote', { id: 'provider_image', sourcePath: '.staging/art/processed.png', overwrite: true }, h.ctx),
            ).aiLogRow;
          } else {
            provenance = result.provenance!;
            log = readFileSync(join(h.dir, 'docs/AI_LOG.md'), 'utf8').trim().split(NL).pop()!;
          }
          expect(provenance.provider).toBe(chosen);
          expect(provenance.model).toBe(expectedModel);
          expect(log).toContain(label(chosen, expectedModel));
          expect(JSON.stringify(result)).not.toContain('testsecret_');
        },
      ), { numRuns: 30 });
    });
  });

  it('returns MISSING_KEY for the selected provider even when the other provider has a key', async () => {
    await checkAsync('providers.missingKey', fc.asyncProperty(
      providerArb,
      text,
      fc.boolean(),
      async (provider, prompt, absent) => {
        const keys: { gemini?: string; openai?: string } = {
          [other(provider)]: 'testsecret_other',
          ...(absent ? {} : { [provider]: '' }),
        };
        await harness(async (h) => {
          for (const tool of tools) {
            const r = await registry.invoke(tool, inputFor(tool, { provider }, prompt), h.ctx);
            expect(r.ok).toBe(false);
            if (!r.ok) {
              expect(r.error.code).toBe('MISSING_KEY');
              expect(r.error.message).toContain(provider === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY');
            }
          }
          expect(h.calls).toHaveLength(0);
          expect(existsSync(join(h.dir, 'docs/AI_LOG.md'))).toBe(false);
        }, keys);
      },
    ), { numRuns: 12 });
  });

  it('dry runs show the request that a real call sends, without keys, network calls or writes', async () => {
    await harness(async (h) => {
      await checkAsync('providers.dryRun', fc.asyncProperty(
        providerArb,
        fc.constantFrom(...tools),
        text,
        fc.option(text, { nil: undefined }),
        fc.integer({ min: 0, max: 100000 }),
        fc.integer({ min: 1, max: 3 }),
        async (provider, tool, prompt, system, seed, count) => {
          h.calls.length = 0;
          rmSync(join(h.dir, '.staging'), { recursive: true, force: true });
          rmSync(join(h.dir, 'content/_drafts'), { recursive: true, force: true });
          rmSync(join(h.dir, 'docs'), { recursive: true, force: true });
          const input: Record<string, unknown> = inputFor(tool, { provider }, prompt);
          if (tool === 'llm.generate' && system) input.system = system;
          if (tool === 'content.draft') input.seed = seed;
          if (tool === 'art.generate') {
            input.seed = seed;
            input.count = count;
          }
          const before = snapshot(h.dir);
          const g = process.env.GEMINI_API_KEY!;
          const o = process.env.OPENAI_API_KEY!;
          let dry: { provider: AiProvider; model: string; request?: RequestPreview; requests?: RequestPreview[] };
          try {
            delete process.env.GEMINI_API_KEY;
            delete process.env.OPENAI_API_KEY;
            dry = data(await registry.invoke(tool, { ...input, dryRun: true }, h.ctx));
          } finally {
            process.env.GEMINI_API_KEY = g;
            process.env.OPENAI_API_KEY = o;
          }
          expect(h.calls).toHaveLength(0);
          expect(snapshot(h.dir)).toEqual(before);
          const previews = tool === 'art.generate' ? dry.requests! : [dry.request!];
          expect(previews).toHaveLength(tool === 'art.generate' ? count : 1);
          for (const p of previews) {
            expect(p.method).toBe('POST');
            expect(p.provider).toBe(provider);
            expect(p.model).toBe(dry.model);
            expect(providerOfUrl(p.url)).toBe(provider);
            expect(p.url).not.toContain('key=');
            expect(Object.keys(p.headers).map((k) => k.toLowerCase())).toEqual(['content-type']);
            expect(JSON.stringify(p.body)).toContain(prompt);
          }
          data(await registry.invoke(tool, { ...input, dryRun: false }, h.ctx));
          expect(h.calls).toHaveLength(previews.length);
          h.calls.forEach((call, i) => {
            const url = new URL(call.url);
            url.searchParams.delete('key');
            expect(url.origin + url.pathname).toBe(previews[i].url);
            expect(call.body).toEqual(previews[i].body);
          });
        },
      ), { numRuns: 30 });
    });
  });

  it('maps OpenAI image size, background and quality from the preset and call inputs', async () => {
    await harness(async (h) => {
      await checkAsync('providers.imageMapping', fc.asyncProperty(
        fc.integer({ min: 1, max: 512 }),
        fc.integer({ min: 1, max: 512 }),
        fc.constantFrom('transparent', 'chroma_green', 'chroma_magenta', 'solid_white', 'solid_black', 'opaque'),
        fc.constantFrom('sprite', 'icon', 'portrait', 'background'),
        fc.option(fc.constantFrom('low', 'medium', 'high', 'auto'), { nil: undefined }),
        fc.boolean(),
        async (width, height, backgroundMode, assetClass, presetQuality, reference) => {
          const path = join(h.dir, 'content/assets/presets/test_style.json');
          const preset = JSON.parse(readFileSync(join(repo, 'content/assets/presets/test_style.json'), 'utf8')) as Record<string, unknown>;
          preset.targetResolutions = { [assetClass]: { width, height } };
          preset.backgroundMode = backgroundMode;
          if (presetQuality) preset.imageQuality = presetQuality;
          if (reference) writeFileSync(join(h.dir, 'reference.png'), h.png);
          preset.referenceImages = reference ? ['reference.png'] : [];
          writeFileSync(path, JSON.stringify(preset));

          const input = { provider: 'openai', presetId: 'test_style', assetClass, slots: { subject: 'gray circle' }, seed: 7 };
          const dry = data<{ requests: RequestPreview[] }>(await registry.invoke('art.generate', { ...input, dryRun: true }, h.ctx));
          h.calls.length = 0;
          data(await registry.invoke('art.generate', input, h.ctx));
          const call = h.calls[0];
          const body = call.body;
          const [w, ht] = String(body.size).split('x').map(Number);
          expect(w % 16).toBe(0);
          expect(ht % 16).toBe(0);
          expect(w * ht).toBeGreaterThanOrEqual(655360);
          expect(w / ht).toBeLessThanOrEqual(3);
          expect(ht / w).toBeLessThanOrEqual(3);
          if (width / height >= 1.15) expect(w).toBeGreaterThan(ht);
          if (height / width >= 1.15) expect(ht).toBeGreaterThan(w);
          expect(body.background).toBe(backgroundMode === 'transparent' ? 'transparent' : 'opaque');
          expect(body.output_format).toBe('png');
          expect(body.quality).toBe(presetQuality ?? (assetClass === 'portrait' || assetClass === 'background' ? 'high' : 'medium'));
          expect(call.url.endsWith(reference ? '/images/edits' : '/images/generations')).toBe(true);
          if (reference) {
            expect(body.images).toEqual([{ image_url: 'data:image/png;base64,' + Buffer.from(h.png).toString('base64') }]);
            expect(JSON.stringify(dry.requests[0].body)).toContain('reference.png');
          }
          const overridden = data<{ requests: RequestPreview[] }>(await registry.invoke('art.generate', {
            ...input, size: '1024x1536', quality: 'low', background: 'opaque', dryRun: true,
          }, h.ctx));
          expect(overridden.requests[0].body).toMatchObject({ size: '1024x1536', quality: 'low', background: 'opaque' });
        },
      ), { numRuns: 30 });
    });
  });

  it('follows fallbacks on retryable errors, stops on other errors, and redacts keys', async () => {
    await checkAsync('providers.fallback', fc.asyncProperty(
      fc.constantFrom(...tools),
      fc.constantFrom(400, 401, 403, 404, 429, 500, 503),
      fc.boolean(),
      fc.integer({ min: 1, max: 3 }),
      secretArb,
      async (tool, status, cross, failures, secret) => {
        await harness(async (h) => {
          const cfgPath = join(h.dir, 'tools/assets/models.json');
          const cfg = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
            alternateProviders: { openai: { model: string; fallbackModels: string[]; crossProviderFallbacks?: unknown[] } };
            image: { model: string };
          };
          if (cross) {
            cfg.alternateProviders.openai.crossProviderFallbacks = [{ provider: 'gemini', model: cfg.image.model }];
            writeFileSync(cfgPath, JSON.stringify(cfg));
          }
          const textCfg = readLlmConfig().alternateProviders!.openai!;
          const expected = tool === 'art.generate'
            ? [cfg.alternateProviders.openai.model, ...cfg.alternateProviders.openai.fallbackModels, ...(cross ? [cfg.image.model] : [])]
            : [textCfg.model, ...textCfg.fallbackModels];
          const retryable = status === 404 || status === 429 || status >= 500;
          h.failStatus = status;
          h.failFirst = failures;
          const r = await registry.invoke(tool, inputFor(tool, { provider: 'openai' }), h.ctx);
          expect(JSON.stringify(r)).not.toContain(secret);
          if (!retryable) {
            expect(r.ok).toBe(false);
            expect(h.calls).toHaveLength(1);
          } else if (failures >= expected.length) {
            expect(r.ok).toBe(false);
            expect(h.calls.map(modelOf)).toEqual(expected);
          } else {
            const result = data<{ provider: AiProvider; model: string }>(r);
            expect(h.calls.map(modelOf)).toEqual(expected.slice(0, failures + 1));
            expect(result.model).toBe(expected[failures]);
            expect(result.provider).toBe(providerOfUrl(h.calls[h.calls.length - 1].url));
          }
          const attempts: string[] = [];
          const chain = [{ provider: 'openai' as const, model: 'first' }, { provider: 'openai' as const, model: 'second' }];
          const out = await runFallbackChain(chain, async (t, i) => {
            attempts.push(t.model);
            if (i === 0) throw new RoutingError('IO_ERROR', 'retry', retryable);
            return t.model;
          }, (e) => e instanceof RoutingError && e.retryable).catch(() => 'failed');
          expect(out).toBe(retryable ? 'second' : 'failed');
          expect(attempts).toEqual(retryable ? ['first', 'second'] : ['first']);

          // Default Gemini art calls keep their previous behavior: one request, no fallback.
          if (tool === 'art.generate') {
            h.calls.length = 0;
            h.failFirst = 1;
            const gemini = await registry.invoke(tool, inputFor(tool, {}), h.ctx);
            expect(gemini.ok).toBe(false);
            expect(h.calls.map(modelOf)).toEqual([cfg.image.model]);
          }
        }, { gemini: secret + '_g', openai: secret });
      },
    ), { numRuns: 20 });
  });

  it('routes OpenAI Responses image driver models through /v1/responses, scrubs dry-run refs, records both driverModel and imageModel, and stops on refusals', async () => {
    await harness(async (h) => {
      await checkAsync('providers.openaiResponsesImage', fc.asyncProperty(
        text,
        fc.constantFrom('sprite', 'portrait', 'background'),
        fc.integer({ min: 1, max: 100000 }),
        fc.boolean(),
        async (subject, assetClass, seed, withRef) => {
          h.calls.length = 0;
          const refRel = 'ref_oath.png';
          if (withRef) writeFileSync(join(h.dir, refRel), h.png);
          const input = {
            provider: 'openai' as const,
            model: 'gpt-6.3-astra',
            presetId: 'test_style',
            assetClass,
            slots: { subject },
            seed,
            ...(withRef ? { extraReferenceImages: [refRel] } : {}),
          };

          const dry = data<{ requests: RequestPreview[]; model: string }>(
            await registry.invoke('art.generate', { ...input, dryRun: true }, h.ctx),
          );
          expect(h.calls).toHaveLength(0);
          expect(dry.requests[0].url).toBe('https://api.openai.com/v1/responses');
          const dryBody = dry.requests[0].body;
          expect(dryBody.model).toBe('gpt-6.3-astra');
          expect(dryBody.tool_choice).toEqual({ type: 'image_generation' });
          const dryTools = dryBody.tools as Array<Record<string, unknown>>;
          expect(dryTools[0].type).toBe('image_generation');
          expect(dryTools[0].model).toBe('gpt-image-2.6-sunburst');
          if (withRef) {
            expect(JSON.stringify(dryBody.input)).toContain('<base64 data URL of ' + refRel + '>');
          }

          const res = data<{
            model: string;
            stagedFiles: Array<{ path: string; provenancePath: string }>;
            provenance: ProvenanceEntry;
          }>(await registry.invoke('art.generate', input, h.ctx));
          expect(h.calls).toHaveLength(1);
          expect(h.calls[0].url).toBe('https://api.openai.com/v1/responses');
          expect(res.model).toBe('gpt-6.3-astra');
          expect(res.provenance.driverModel).toBe('gpt-6.3-astra');
          expect(res.provenance.imageModel).toBe('gpt-image-2.6-sunburst');

          const sidecar = JSON.parse(readFileSync(join(h.dir, res.stagedFiles[0].provenancePath), 'utf8')) as ProvenanceEntry;
          expect(sidecar.provider).toBe('openai');
          expect(sidecar.model).toBe('gpt-6.3-astra');
          expect(sidecar.driverModel).toBe('gpt-6.3-astra');
          expect(sidecar.imageModel).toBe('gpt-image-2.6-sunburst');

          const promoted = data<{ aiLogRow: string }>(
            await registry.invoke('art.promote', {
              id: 'astra_test_img',
              sourcePath: res.stagedFiles[0].path,
              overwrite: true,
            }, h.ctx),
          );
          expect(promoted.aiLogRow).toContain('OpenAI (gpt-6.3-astra -> gpt-image-2.6-sunburst) via art.generate');
        },
      ), { numRuns: 20 });
    });

    // Verify refusal responses fail with retryable: false and never leak OPENAI_API_KEY
    await checkAsync('providers.openaiResponsesRefusal', fc.asyncProperty(
      secretArb,
      text,
      async (secret, reason) => {
        const dir = mkdtempSync(join(tmpdir(), 'aijam-astra-refusal-'));
        const savedFetch = globalThis.fetch;
        const savedKey = process.env.OPENAI_API_KEY;
        try {
          cpSync(join(repo, 'content'), join(dir, 'content'), { recursive: true });
          mkdirSync(join(dir, 'tools/assets'), { recursive: true });
          cpSync(join(repo, 'tools/assets/models.json'), join(dir, 'tools/assets/models.json'));
          process.env.OPENAI_API_KEY = secret;
          let callCount = 0;
          globalThis.fetch = (async () => {
            callCount++;
            return Response.json({
              model: 'gpt-6.3-astra',
              status: 'completed',
              output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'Refused: ' + reason + ' ' + secret }] }],
            });
          }) as typeof fetch;
          const ctx = createDefaultToolContext({ repoRoot: dir });
          const r = await registry.invoke('art.generate', {
            provider: 'openai',
            model: 'gpt-6.3-astra',
            presetId: 'test_style',
            assetClass: 'icon',
            slots: { subject: 'red rune' },
            seed: 9,
          }, ctx);
          expect(r.ok).toBe(false);
          expect(callCount).toBe(1);
          if (!r.ok) {
            expect(r.error.code).toBe('IO_ERROR');
            expect(JSON.stringify(r.error)).not.toContain(secret);
            expect((r.error.details as Record<string, unknown>)?.retryable).toBe(false);
          }
        } finally {
          globalThis.fetch = savedFetch;
          if (savedKey === undefined) delete process.env.OPENAI_API_KEY;
          else process.env.OPENAI_API_KEY = savedKey;
          rmSync(dir, { recursive: true, force: true });
        }
      },
    ), { numRuns: 10 });
  });
});
