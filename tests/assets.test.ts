import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AssetLoader } from '../src/assets/loader.ts';
import { createDefaultToolContext, createDefaultToolRegistry } from '../tools/core/index.ts';
import {
  createBlankImage,
  decodePng,
  encodePng,
  setAssetFetchOverride,
  setAudioProviderOverride,
  setFfmpegRunnerOverride,
  setImageProviderOverride,
  writePngFile,
} from '../tools/assets/index.ts';

const tempDirs: string[] = [];

function makeTempRepo(): { repoRoot: string; contentDir: string; schemasDir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'ai-jam-assets-test-'));
  tempDirs.push(dir);
  mkdirSync(join(dir, 'content', 'assets', 'presets'), { recursive: true });
  mkdirSync(join(dir, 'tools', 'assets'), { recursive: true });
  mkdirSync(join(dir, 'docs'), { recursive: true });
  mkdirSync(join(dir, 'schemas'), { recursive: true });

  // Copy neutral test_style preset and models.json from real repo
  const realRoot = join(new URL('..', import.meta.url).pathname);
  writeFileSync(
    join(dir, 'content', 'assets', 'presets', 'test_style.json'),
    readFileSync(join(realRoot, 'content', 'assets', 'presets', 'test_style.json'), 'utf8'),
  );
  writeFileSync(
    join(dir, 'tools', 'assets', 'models.json'),
    readFileSync(join(realRoot, 'tools', 'assets', 'models.json'), 'utf8'),
  );
  writeFileSync(
    join(dir, 'content', 'assets', 'manifest.json'),
    JSON.stringify({ schemaVersion: 1, assets: [] }, null, 2) + '\n',
  );
  writeFileSync(
    join(dir, 'docs', 'AI_LOG.md'),
    '# AI tool disclosure log\n\n| Date | Discipline | Tool and model | What it was used for | Human edits / review |\n| --- | --- | --- | --- | --- |\n',
  );

  return createDefaultToolContext({ repoRoot: dir });
}

function makeTestCirclePng(size = 32): Uint8Array {
  const img = createBlankImage(size, size);
  const cx = size / 2;
  const cy = size / 2;
  const r = size * 0.32;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const dist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      if (dist <= r) {
        // Off-palette gray (#7B7B7B) to test quantization
        img.data[idx] = 0x7b;
        img.data[idx + 1] = 0x7b;
        img.data[idx + 2] = 0x7b;
        img.data[idx + 3] = 255;
      } else {
        // Chroma magenta background (#FF00FF)
        img.data[idx] = 255;
        img.data[idx + 1] = 0;
        img.data[idx + 2] = 255;
        img.data[idx + 3] = 255;
      }
    }
  }
  return encodePng(img);
}

afterEach(() => {
  setImageProviderOverride(null);
  setAudioProviderOverride(null);
  setAssetFetchOverride(null);
  setFfmpegRunnerOverride(null);
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

describe('Phase C: Art & Audio Asset Pipeline', () => {
  it('registers all 11 art and audio tools in createDefaultToolRegistry', () => {
    const registry = createDefaultToolRegistry();
    const names = registry.list().map((t) => t.name);
    for (const expected of [
      'art.validatePreset',
      'art.generate',
      'art.process',
      'art.pack',
      'art.check',
      'art.promote',
      'art.list',
      'art.inspect',
      'audio.generate',
      'audio.process',
      'audio.promote',
    ]) {
      expect(names).toContain(expected);
    }
  });

  it('round-trips RGBA PNG deterministically in pure TypeScript', () => {
    const raw = makeTestCirclePng(16);
    const decoded = decodePng(raw);
    expect(decoded.width).toBe(16);
    expect(decoded.height).toBe(16);
    const reencoded = encodePng(decoded);
    expect(Buffer.compare(Buffer.from(raw), Buffer.from(reencoded))).toBe(0);
  });

  it('validates neutral test_style preset and catches invalid presets', async () => {
    const ctx = makeTempRepo();
    const registry = createDefaultToolRegistry();

    const ok = await registry.invoke('art.validatePreset', { presetId: 'test_style' }, ctx);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      const data = ok.data as { valid: boolean; checkedCount: number };
      expect(data.valid).toBe(true);
      expect(data.checkedCount).toBe(1);
    }

    // Write a broken preset (missing slot in template + missing reference image)
    writeFileSync(
      join(ctx.contentDir, 'assets', 'presets', 'bad_style.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'bad_style',
        name: 'Broken',
        palette: ['#000000', '#FFFFFF'],
        gridSize: 16,
        targetResolutions: { icon: { width: 16, height: 16 } },
        referenceImages: ['nonexistent/ref.png'],
        promptTemplate: 'Static shape',
        requiredSlots: ['missing_slot'],
        negativeConstraints: [],
        backgroundMode: 'transparent',
        seedPolicy: { mode: 'required' },
      }),
    );

    const bad = await registry.invoke('art.validatePreset', { presetId: 'bad_style' }, ctx);
    expect(bad.ok).toBe(true);
    if (bad.ok) {
      const data = bad.data as { valid: boolean; reports: Array<{ issues: Array<{ path: string }> }> };
      expect(data.valid).toBe(false);
      expect(data.reports[0].issues.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('art.generate supports dryRun, MISSING_KEY error, and mocked Gemini generation with provenance', async () => {
    const ctx = makeTempRepo();
    const registry = createDefaultToolRegistry();

    // dryRun needs no API key
    const dry = await registry.invoke(
      'art.generate',
      {
        presetId: 'test_style',
        assetClass: 'icon',
        slots: { subject: 'plain gray circle' },
        seed: 42,
        name: 'circle_dry',
        dryRun: true,
      },
      ctx,
    );
    expect(dry.ok).toBe(true);
    expect(existsSync(join(ctx.repoRoot, '.staging', 'art', 'circle_dry.png'))).toBe(false);

    // Missing GEMINI_API_KEY fails cleanly with MISSING_KEY
    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const missing = await registry.invoke(
        'art.generate',
        {
          presetId: 'test_style',
          assetClass: 'icon',
          slots: { subject: 'plain gray circle' },
          seed: 42,
        },
        ctx,
      );
      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(missing.error.code).toBe('MISSING_KEY');
      }
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    }

    // Mocked provider generation writes staged PNG + provenance sidecar
    const circleBytes = makeTestCirclePng(32);
    setImageProviderOverride({
      providerName: 'mock-gemini',
      async generate(req) {
        expect(req.prompt).toContain('plain gray circle');
        expect(req.seed).toBe(42);
        return {
          model: req.model,
          mimeType: 'image/png',
          bytes: circleBytes,
        };
      },
    });

    const gen = await registry.invoke(
      'art.generate',
      {
        presetId: 'test_style',
        assetClass: 'icon',
        slots: { subject: 'plain gray circle' },
        seed: 42,
        name: 'gray_circle',
      },
      ctx,
    );
    expect(gen.ok).toBe(true);
    if (gen.ok) {
      const data = gen.data as { stagedFiles: Array<{ path: string; provenancePath: string }> };
      expect(data.stagedFiles).toHaveLength(1);
      expect(existsSync(join(ctx.repoRoot, data.stagedFiles[0].path))).toBe(true);
      expect(existsSync(join(ctx.repoRoot, data.stagedFiles[0].provenancePath))).toBe(true);
    }
  });

  it('art.process -> art.check -> art.pack -> art.promote -> art.list/inspect full pipeline', async () => {
    const ctx = makeTempRepo();
    const registry = createDefaultToolRegistry();

    const stagingDir = join(ctx.repoRoot, '.staging', 'art');
    mkdirSync(stagingDir, { recursive: true });
    writeFileSync(join(stagingDir, 'raw_circle.png'), makeTestCirclePng(32));

    // Raw image fails consistency check (off-palette gray + magenta opaque bg + wrong size for icon)
    const rawCheck = await registry.invoke(
      'art.check',
      { presetId: 'test_style', assetClass: 'icon', paths: ['.staging/art/raw_circle.png'] },
      ctx,
    );
    expect(rawCheck.ok).toBe(true);
    if (rawCheck.ok) {
      const data = rawCheck.data as { passed: boolean; failedCount: number };
      expect(data.passed).toBe(false);
      expect(data.failedCount).toBe(1);
    }

    // dryRun art.process writes nothing
    const procDry = await registry.invoke(
      'art.process',
      {
        inputPath: '.staging/art/raw_circle.png',
        outputPath: '.staging/art/clean_circle.png',
        presetId: 'test_style',
        assetClass: 'icon',
        dryRun: true,
      },
      ctx,
    );
    expect(procDry.ok).toBe(true);
    expect(existsSync(join(stagingDir, 'clean_circle.png'))).toBe(false);

    // Real deterministic art.process with layer splitting for rig parts
    const proc1 = await registry.invoke(
      'art.process',
      {
        inputPath: '.staging/art/raw_circle.png',
        outputPath: '.staging/art/clean_circle.png',
        presetId: 'test_style',
        assetClass: 'icon',
        outline: { enabled: true, color: '#000000', thickness: 1 },
        splitLayers: [
          { name: 'top_half', x: 0, y: 0, width: 16, height: 8 },
          { name: 'bottom_half', x: 0, y: 8, width: 16, height: 8 },
        ],
      },
      ctx,
    );
    expect(proc1.ok).toBe(true);
    const proc2 = await registry.invoke(
      'art.process',
      {
        inputPath: '.staging/art/raw_circle.png',
        outputPath: '.staging/art/clean_circle_2.png',
        presetId: 'test_style',
        assetClass: 'icon',
        outline: { enabled: true, color: '#000000', thickness: 1 },
      },
      ctx,
    );
    expect(proc2.ok).toBe(true);
    if (proc1.ok && proc2.ok) {
      expect((proc1.data as { sha256: string }).sha256).toBe(
        (proc2.data as { sha256: string }).sha256,
      );
      expect((proc1.data as { layers: unknown[] }).layers).toHaveLength(2);
    }

    // Cleaned image passes consistency check with 100% palette compliance!
    const cleanCheck = await registry.invoke(
      'art.check',
      { presetId: 'test_style', assetClass: 'icon', paths: ['.staging/art/clean_circle.png'] },
      ctx,
    );
    expect(cleanCheck.ok).toBe(true);
    if (cleanCheck.ok) {
      const data = cleanCheck.data as {
        passed: boolean;
        results: Array<{ paletteCompliancePct: number; hasTransparentBackground: boolean }>;
      };
      expect(data.passed).toBe(true);
      expect(data.results[0].paletteCompliancePct).toBe(100);
      expect(data.results[0].hasTransparentBackground).toBe(true);
    }

    // Pack split rig parts into a typed SpriteAtlas
    const pack = await registry.invoke(
      'art.pack',
      {
        atlasId: 'test_parts_atlas',
        inputs: [
          { name: 'top', path: '.staging/art/clean_circle_top_half.png', part: 'upper' },
          { name: 'bottom', path: '.staging/art/clean_circle_bottom_half.png', part: 'lower' },
        ],
        outputImagePath: '.staging/art/test_parts_atlas.png',
        outputAtlasPath: '.staging/art/test_parts_atlas.json',
        padding: 1,
      },
      ctx,
    );
    expect(pack.ok).toBe(true);
    if (pack.ok) {
      const data = pack.data as { frameCount: number; atlas: { frames: Record<string, { part?: string }> } };
      expect(data.frameCount).toBe(2);
      expect(data.atlas.frames.top.part).toBe('upper');
    }

    // Promote clean icon into public/assets/art + manifest + AI_LOG
    const promote = await registry.invoke(
      'art.promote',
      {
        id: 'test_circle_icon',
        sourcePath: '.staging/art/clean_circle.png',
        tags: ['neutral'],
      },
      ctx,
    );
    expect(promote.ok).toBe(true);
    expect(existsSync(join(ctx.repoRoot, 'public', 'assets', 'art', 'test_circle_icon.png'))).toBe(true);
    expect(readFileSync(join(ctx.repoRoot, 'docs', 'AI_LOG.md'), 'utf8')).toContain('test_circle_icon');

    // Duplicate promote without overwrite fails with ALREADY_EXISTS
    const dup = await registry.invoke(
      'art.promote',
      {
        id: 'test_circle_icon',
        sourcePath: '.staging/art/clean_circle.png',
      },
      ctx,
    );
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.error.code).toBe('ALREADY_EXISTS');

    // List and inspect
    const listed = await registry.invoke('art.list', { kind: 'image', includeStaged: true }, ctx);
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      const data = listed.data as { assets: Array<{ id: string }>; presets: string[]; stagedFiles: string[] };
      expect(data.assets.map((a) => a.id)).toContain('test_circle_icon');
      expect(data.presets).toContain('test_style');
      expect(data.stagedFiles.length).toBeGreaterThan(0);
    }

    const inspected = await registry.invoke('art.inspect', { id: 'test_circle_icon' }, ctx);
    expect(inspected.ok).toBe(true);
    if (inspected.ok) {
      const data = inspected.data as { exists: boolean; imageInfo: { width: number; height: number } | null };
      expect(data.exists).toBe(true);
      expect(data.imageInfo?.width).toBe(16);
      expect(data.imageInfo?.height).toBe(16);
    }
  });

  it('audio.generate fails with MISSING_KEY when ELEVENLABS_API_KEY unset, and works with mocked provider -> process -> promote', async () => {
    const ctx = makeTempRepo();
    const registry = createDefaultToolRegistry();

    const prevKey = process.env.ELEVENLABS_API_KEY;
    delete process.env.ELEVENLABS_API_KEY;
    try {
      const missing = await registry.invoke(
        'audio.generate',
        { kind: 'sfx', prompt: 'short neutral click' },
        ctx,
      );
      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(missing.error.code).toBe('MISSING_KEY');
      }
    } finally {
      if (prevKey !== undefined) process.env.ELEVENLABS_API_KEY = prevKey;
    }

    // Mocked ElevenLabs provider
    setAudioProviderOverride({
      providerName: 'mock-elevenlabs',
      async generate(req) {
        expect(req.kind).toBe('sfx');
        return {
          provider: 'mock-elevenlabs',
          endpoint: req.sfxEndpoint,
          mimeType: 'audio/mpeg',
          bytes: new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00]),
        };
      },
    });

    const gen = await registry.invoke(
      'audio.generate',
      { kind: 'sfx', prompt: 'short neutral click', name: 'click_raw' },
      ctx,
    );
    expect(gen.ok).toBe(true);

    // Mock ffmpeg runner for audio.process
    setFfmpegRunnerOverride(async (bin, args) => {
      expect(bin).toBe('ffmpeg');
      const outPath = args[args.length - 1];
      writeFileSync(outPath, Buffer.from('OggS-mock-processed-audio'));
      return { stdout: '', stderr: '' };
    });

    const procDry = await registry.invoke(
      'audio.process',
      {
        inputPath: '.staging/audio/click_raw.mp3',
        outputPath: '.staging/audio/click.ogg',
        format: 'ogg',
        dryRun: true,
      },
      ctx,
    );
    expect(procDry.ok).toBe(true);
    expect(existsSync(join(ctx.repoRoot, '.staging', 'audio', 'click.ogg'))).toBe(false);

    const proc = await registry.invoke(
      'audio.process',
      {
        inputPath: '.staging/audio/click_raw.mp3',
        outputPath: '.staging/audio/click.ogg',
        format: 'ogg',
        targetLufs: -16,
      },
      ctx,
    );
    expect(proc.ok).toBe(true);
    if (proc.ok) {
      const data = proc.data as { ffmpegArgs: string[]; written: boolean };
      expect(data.written).toBe(true);
      expect(data.ffmpegArgs.join(' ')).toContain('loudnorm=I=-16');
    }

    const promote = await registry.invoke(
      'audio.promote',
      {
        id: 'sfx_neutral_click',
        sourcePath: '.staging/audio/click.ogg',
        tags: ['neutral'],
      },
      ctx,
    );
    expect(promote.ok).toBe(true);
    expect(existsSync(join(ctx.repoRoot, 'public', 'assets', 'audio', 'sfx_neutral_click.ogg'))).toBe(true);
    expect(readFileSync(join(ctx.repoRoot, 'docs', 'AI_LOG.md'), 'utf8')).toContain('sfx_neutral_click');
  });

  it('AssetLoader reloads cached textures and atlases on asset change events with cache busting', async () => {
    const loadedImageUrls: string[] = [];
    const fetchedUrls: string[] = [];

    const fakeFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.includes('manifest.json')) {
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            assets: [
              { id: 'test_sprite', kind: 'image', path: './assets/art/test.png', tags: [] },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          schemaVersion: 1,
          id: 'test_atlas',
          image: './assets/art/test.png',
          width: 16,
          height: 16,
          padding: 0,
          frames: { a: { x: 0, y: 0, w: 16, h: 16, pivotX: 0.5, pivotY: 0.5 } },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const loader = new AssetLoader({
      manifestUrl: './assets/manifest.json',
      fetchImpl: fakeFetch,
      loadImageImpl: async (url) => {
        loadedImageUrls.push(url);
        return { src: url } as unknown as HTMLImageElement;
      },
    });

    await loader.loadManifest();
    await loader.loadAtlas('./assets/art/test_atlas.json');
    expect(loadedImageUrls).toEqual(['./assets/art/test.png']);

    const events: string[] = [];
    loader.onReload((ev) => events.push(ev.file));
    await loader.handleAssetChange({
      file: 'public/assets/art/test.png',
      kind: 'image',
      timestamp: 12345,
    });

    expect(events).toEqual(['public/assets/art/test.png']);
    expect(loadedImageUrls).toHaveLength(2);
    expect(loadedImageUrls[1]).toContain('?v=');
  });

  it('png writePngFile helper writes valid PNG to disk', () => {
    const ctx = makeTempRepo();
    const img = createBlankImage(4, 4);
    const p = join(ctx.repoRoot, '.staging', 'dot.png');
    mkdirSync(join(ctx.repoRoot, '.staging'), { recursive: true });
    writePngFile(p, img);
    const decoded = decodePng(new Uint8Array(readFileSync(p)));
    expect(decoded.width).toBe(4);
    expect(decoded.height).toBe(4);
  });
});
