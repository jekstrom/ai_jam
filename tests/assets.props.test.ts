/** Property tests for the art & audio asset pipeline: PNG codec, image ops, and registry tools with mocked providers. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, it } from 'vitest';
import * as fc from 'fast-check';
import { AssetLoader } from '../src/assets/loader.ts';
import { checkImageConsistency, resizeImage } from '../tools/assets/imageOps.ts';
import { StylePresetSchema } from '../src/assets/schemas.ts';
import { createDefaultToolContext, createDefaultToolRegistry } from '../tools/core/index.ts';
import {
  createBlankImage,
  decodePng,
  encodePng,
  quantizePalette,
  resizeNearest,
  setAudioProviderOverride,
  setFfmpegRunnerOverride,
  setImageProviderOverride,
  writePngFile,
  type RgbaImage,
} from '../tools/assets/index.ts';
import { check, checkAsync } from './support/params.ts';
import { buildAudioFilterChain } from '../tools/assets/audioTools.ts';

const repoRoot = resolve(import.meta.dirname, '..');

const imageArb: fc.Arbitrary<RgbaImage> = fc
  .tuple(fc.integer({ min: 1, max: 24 }), fc.integer({ min: 1, max: 24 }))
  .chain(([width, height]) =>
    fc.uint8Array({ minLength: width * height * 4, maxLength: width * height * 4 }).map((data) => ({ width, height, data })),
  );

const hexArb = fc.array(fc.constantFrom(...'0123456789ABCDEF'.split('')), { minLength: 6, maxLength: 6 }).map((c) => '#' + c.join(''));

function sameImage(a: RgbaImage, b: RgbaImage): boolean {
  if (a.width !== b.width || a.height !== b.height || a.data.length !== b.data.length) return false;
  for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) return false;
  return true;
}

describe('PNG codec properties', () => {
  it('decode(encode(image)) equals the image for any RGBA image', async () => {
    await check('png.roundtrip', fc.property(imageArb, (img) => sameImage(decodePng(encodePng(img)), img)));
  });

  it('encoding is deterministic', async () => {
    await check('png.deterministic', fc.property(imageArb, (img) => {
      const a = encodePng(img);
      const b = encodePng({ width: img.width, height: img.height, data: img.data.slice() });
      return Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0 && a[0] === 0x89 && a[1] === 0x50;
    }));
  });

  it('rejects buffers without the PNG signature and truncated data without hanging', async () => {
    await check('png.rejects', fc.property(fc.uint8Array({ maxLength: 64 }), imageArb, fc.nat(), (junk, img, cut) => {
      const bad = new Uint8Array([0, ...junk]);
      let threw = false;
      try { decodePng(bad); } catch { threw = true; }
      if (!threw) return false;
      // Truncation may drop only trailing chunks (e.g. IEND); decoding must either succeed or throw, never hang.
      const enc = encodePng(img);
      const truncated = enc.subarray(0, Math.min(enc.length - 1, 8 + (cut % Math.max(1, enc.length - 8))));
      try {
        const d = decodePng(truncated);
        return d.width === img.width && d.height === img.height;
      } catch (err) {
        return err instanceof Error;
      }
    }));
  });

  it('writePngFile writes a PNG that decodes to the same image', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'png-prop-'));
    try {
      await check('png.writeFile', fc.property(imageArb, (img) => {
        const p = join(dir, 'x.png');
        writePngFile(p, img);
        return sameImage(decodePng(new Uint8Array(readFileSync(p))), img);
      }), { numRuns: 30 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('image op properties', () => {
  it('palette quantization only emits palette colours (or transparent black) and keeps dimensions', async () => {
    await check('image.quantize', fc.property(imageArb, fc.array(hexArb, { minLength: 1, maxLength: 8 }), fc.constantFrom('none', 'bayer2x2', 'bayer4x4', 'floyd_steinberg'), (img, palette, dither) => {
      const out = quantizePalette(img, palette, dither as never);
      if (out.width !== img.width || out.height !== img.height) return false;
      const allowed = new Set(palette.map((h) => h.toUpperCase()));
      for (let i = 0; i < out.data.length; i += 4) {
        const hex = '#' + [out.data[i], out.data[i + 1], out.data[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
        if (out.data[i + 3] === 0) {
          if (hex !== '#000000') return false;
        } else if (!allowed.has(hex) || out.data[i + 3] !== 255) return false;
      }
      return true;
    }));
  });

  it('resize hits the target dimensions for any source and target, with or without trimming', async () => {
    await check('image.resize', fc.property(imageArb, fc.integer({ min: 1, max: 64 }), fc.integer({ min: 1, max: 64 }), fc.boolean(), fc.constantFrom('center', 'bottom_center', 'top_left'), (img, width, height, trim, padMode) => {
      const out = resizeNearest(img, { width, height, trim, padMode: padMode as never });
      return out.width === width && out.height === height && out.data.length === width * height * 4;
    }));
  });

  it('resize with grid snapping produces multiples of the grid that are at least the requested size', async () => {
    await check('image.resizeGrid', fc.property(imageArb, fc.integer({ min: 1, max: 40 }), fc.integer({ min: 1, max: 40 }), fc.integer({ min: 1, max: 16 }), (img, width, height, grid) => {
      const out = resizeNearest(img, { width, height, trim: false, padMode: 'center', snapToGrid: grid });
      return out.width % grid === 0 && out.height % grid === 0 && out.width >= width && out.height >= height;
    }));
  });
});

// ---- Registry-level pipeline properties with mocked providers ----

const tempDirs: string[] = [];
function makeTempRepo(): { repoRoot: string; contentDir: string; schemasDir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'ai-jam-assets-prop-'));
  tempDirs.push(dir);
  mkdirSync(join(dir, 'content', 'assets', 'presets'), { recursive: true });
  mkdirSync(join(dir, 'tools', 'assets'), { recursive: true });
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'content', 'assets', 'presets', 'test_style.json'), readFileSync(join(repoRoot, 'content', 'assets', 'presets', 'test_style.json')));
  writeFileSync(join(dir, 'tools', 'assets', 'models.json'), readFileSync(join(repoRoot, 'tools', 'assets', 'models.json')));
  writeFileSync(join(dir, 'content', 'assets', 'manifest.json'), JSON.stringify({ schemaVersion: 1, assets: [] }, null, 2) + '\n');
  writeFileSync(join(dir, 'docs', 'AI_LOG.md'), '# AI tool disclosure log\n\n| Date | Discipline | Tool and model | What it was used for | Human edits / review |\n| --- | --- | --- | --- | --- |\n');
  return createDefaultToolContext({ repoRoot: dir });
}

afterEach(() => {
  setImageProviderOverride(null);
  setAudioProviderOverride(null);
  setFfmpegRunnerOverride(null);
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function circlePng(size: number, rgb: [number, number, number]): Uint8Array {
  const img = createBlankImage(size, size);
  const r = size * 0.32;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const inside = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) <= r;
      img.data[idx] = inside ? rgb[0] : 255;
      img.data[idx + 1] = inside ? rgb[1] : 0;
      img.data[idx + 2] = inside ? rgb[2] : 255;
      img.data[idx + 3] = 255;
    }
  }
  return encodePng(img);
}

const registry = createDefaultToolRegistry();

describe('art and audio tool properties', () => {
  it('all art and audio tools are registered', () => {
    const names = registry.list().map((t) => t.name);
    for (const n of ['art.validatePreset', 'art.generate', 'art.process', 'art.pack', 'art.check', 'art.promote', 'art.list', 'art.inspect', 'audio.generate', 'audio.process', 'audio.promote']) {
      if (!names.includes(n)) throw new Error(`missing ${n}`);
    }
  });

  it('art.generate dryRun never writes and never needs a key; without a key and without dryRun it fails with MISSING_KEY', async () => {
    const prev = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      await checkAsync('art.generate.dry', fc.asyncProperty(fc.integer({ min: 0, max: 1e6 }), fc.constantFrom('icon', 'sprite', 'tile', 'part'), fc.stringMatching(/^[a-z][a-z0-9_]{0,10}$/), async (seed, assetClass, name) => {
        const ctx = makeTempRepo();
        const dry = await registry.invoke('art.generate', { presetId: 'test_style', assetClass, slots: { subject: 'plain shape' }, seed, name, dryRun: true }, ctx);
        if (!dry.ok) return false;
        if (existsSync(join(ctx.repoRoot, '.staging', 'art', `${name}.png`))) return false;
        const wet = await registry.invoke('art.generate', { presetId: 'test_style', assetClass, slots: { subject: 'plain shape' }, seed, name }, ctx);
        return !wet.ok && wet.error.code === 'MISSING_KEY';
      }), { numRuns: 8 });
    } finally {
      if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
    }
  });

  it('mocked art.generate stages a PNG plus provenance for any seed', async () => {
    setImageProviderOverride({
      providerName: 'mock-gemini',
      async generate(req) {
        return { model: req.model, mimeType: 'image/png', bytes: circlePng(32, [0x7b, 0x7b, 0x7b]) };
      },
    });
    await checkAsync('art.generate.mock', fc.asyncProperty(fc.integer({ min: 0, max: 1e6 }), async (seed) => {
      const ctx = makeTempRepo();
      const gen = await registry.invoke('art.generate', { presetId: 'test_style', assetClass: 'icon', slots: { subject: 'plain gray circle' }, seed, name: 'gray_circle' }, ctx);
      if (!gen.ok) return false;
      const data = gen.data as { stagedFiles: Array<{ path: string; provenancePath: string; seed: number }> };
      return data.stagedFiles.length === 1 && data.stagedFiles[0].seed === seed && existsSync(join(ctx.repoRoot, data.stagedFiles[0].path)) && existsSync(join(ctx.repoRoot, data.stagedFiles[0].provenancePath));
    }), { numRuns: 6 });
  });

  it('art.process is deterministic, respects dryRun, and its output passes art.check with full palette compliance', async () => {
    await checkAsync('art.process.pipeline', fc.asyncProperty(fc.integer({ min: 16, max: 48 }), fc.tuple(fc.integer({ min: 0, max: 255 }), fc.integer({ min: 0, max: 255 }), fc.integer({ min: 0, max: 255 })), async (size, rgb) => {
      fc.pre(!(rgb[0] > 230 && rgb[1] < 25 && rgb[2] > 230));
      const ctx = makeTempRepo();
      const staging = join(ctx.repoRoot, '.staging', 'art');
      mkdirSync(staging, { recursive: true });
      writeFileSync(join(staging, 'raw.png'), circlePng(size, rgb as [number, number, number]));
      const dry = await registry.invoke('art.process', { inputPath: '.staging/art/raw.png', outputPath: '.staging/art/dry.png', presetId: 'test_style', assetClass: 'icon', dryRun: true }, ctx);
      if (!dry.ok || existsSync(join(staging, 'dry.png'))) return false;
      const a = await registry.invoke('art.process', { inputPath: '.staging/art/raw.png', outputPath: '.staging/art/a.png', presetId: 'test_style', assetClass: 'icon' }, ctx);
      const b = await registry.invoke('art.process', { inputPath: '.staging/art/raw.png', outputPath: '.staging/art/b.png', presetId: 'test_style', assetClass: 'icon' }, ctx);
      if (!a.ok || !b.ok) return false;
      if ((a.data as { sha256: string }).sha256 !== (b.data as { sha256: string }).sha256) return false;
      const img = decodePng(new Uint8Array(readFileSync(join(staging, 'a.png'))));
      if (img.width !== 16 || img.height !== 16) return false;
      const chk = await registry.invoke('art.check', { presetId: 'test_style', assetClass: 'icon', paths: ['.staging/art/a.png'] }, ctx);
      if (!chk.ok) return false;
      const res = (chk.data as { results: Array<{ paletteCompliancePct: number }> }).results[0];
      return res.paletteCompliancePct === 100;
    }), { numRuns: 8 });
  });

  it('art.promote adds the asset once, logs it, and refuses duplicates with ALREADY_EXISTS', async () => {
    await checkAsync('art.promote', fc.asyncProperty(fc.stringMatching(/^[a-z][a-z0-9_]{0,12}$/), async (id) => {
      const ctx = makeTempRepo();
      const staging = join(ctx.repoRoot, '.staging', 'art');
      mkdirSync(staging, { recursive: true });
      writeFileSync(join(staging, 'raw.png'), circlePng(32, [0x7b, 0x7b, 0x7b]));
      const proc = await registry.invoke('art.process', { inputPath: '.staging/art/raw.png', outputPath: '.staging/art/clean.png', presetId: 'test_style', assetClass: 'icon' }, ctx);
      if (!proc.ok) return false;
      const first = await registry.invoke('art.promote', { id, sourcePath: '.staging/art/clean.png' }, ctx);
      if (!first.ok) return false;
      if (!existsSync(join(ctx.repoRoot, 'public', 'assets', 'art', `${id}.png`))) return false;
      if (!readFileSync(join(ctx.repoRoot, 'docs', 'AI_LOG.md'), 'utf8').includes(id)) return false;
      const dup = await registry.invoke('art.promote', { id, sourcePath: '.staging/art/clean.png' }, ctx);
      if (dup.ok || dup.error.code !== 'ALREADY_EXISTS') return false;
      const listed = await registry.invoke('art.list', { kind: 'image' }, ctx);
      if (!listed.ok || !(listed.data as { assets: Array<{ id: string }> }).assets.some((a) => a.id === id)) return false;
      const inspected = await registry.invoke('art.inspect', { id }, ctx);
      return inspected.ok && (inspected.data as { exists: boolean }).exists;
    }), { numRuns: 6 });
  });

  it('art.validatePreset accepts the neutral preset and rejects presets with a missing slot and reference', async () => {
    const ctx = makeTempRepo();
    const ok = await registry.invoke('art.validatePreset', { presetId: 'test_style' }, ctx);
    if (!ok.ok || !(ok.data as { valid: boolean }).valid) throw new Error('neutral preset invalid');
    writeFileSync(join(ctx.contentDir, 'assets', 'presets', 'bad_style.json'), JSON.stringify({
      schemaVersion: 1, id: 'bad_style', name: 'Broken', palette: ['#000000', '#FFFFFF'], gridSize: 16,
      targetResolutions: { icon: { width: 16, height: 16 } }, referenceImages: ['nonexistent/ref.png'], promptTemplate: 'Static shape',
      requiredSlots: ['missing_slot'], negativeConstraints: [], backgroundMode: 'transparent', seedPolicy: { mode: 'required' },
    }));
    const bad = await registry.invoke('art.validatePreset', { presetId: 'bad_style' }, ctx);
    if (!bad.ok || (bad.data as { valid: boolean }).valid) throw new Error('broken preset accepted');
  });

  it('audio.generate reports MISSING_KEY without a key; mocked generate -> process -> promote works and dryRun writes nothing', async () => {
    const prev = process.env.ELEVENLABS_API_KEY;
    delete process.env.ELEVENLABS_API_KEY;
    try {
      await checkAsync('audio.pipeline', fc.asyncProperty(fc.constantFrom('sfx', 'music'), fc.stringMatching(/^[a-z][a-z0-9_]{0,10}$/), fc.integer({ min: -30, max: -5 }), async (kind, name, lufs) => {
        const ctx = makeTempRepo();
        setAudioProviderOverride(null);
        const missing = await registry.invoke('audio.generate', { kind, prompt: 'short neutral click' }, ctx);
        if (missing.ok || missing.error.code !== 'MISSING_KEY') { return false; }
        setAudioProviderOverride({
          providerName: 'mock-elevenlabs',
          async generate(req) {
            return { provider: 'mock-elevenlabs', endpoint: req.sfxEndpoint, mimeType: 'audio/mpeg', bytes: new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00]) };
          },
        });
        const gen = await registry.invoke('audio.generate', { kind, prompt: 'short neutral click', name: `${name}_raw` }, ctx);
        if (!gen.ok) { return false; }
        setFfmpegRunnerOverride(async (_bin, args) => {
          writeFileSync(args[args.length - 1], Buffer.from('OggS-mock-processed-audio'));
          return { stdout: '', stderr: '' };
        });
        const input = `.staging/audio/${name}_raw.mp3`;
        if (!existsSync(join(ctx.repoRoot, input))) { return false; }
        const dry = await registry.invoke('audio.process', { inputPath: input, outputPath: `.staging/audio/${name}_dry.ogg`, format: 'ogg', dryRun: true }, ctx);
        if (!dry.ok || existsSync(join(ctx.repoRoot, `.staging/audio/${name}_dry.ogg`))) { return false; }
        const proc = await registry.invoke('audio.process', { inputPath: input, outputPath: `.staging/audio/${name}.ogg`, format: 'ogg', targetLufs: lufs }, ctx);
        if (!proc.ok) { return false; }
        if (!(proc.data as { ffmpegArgs: string[] }).ffmpegArgs.join(' ').includes(`loudnorm=I=${lufs}`)) { return false; }
        const promote = await registry.invoke('audio.promote', { id: name, sourcePath: `.staging/audio/${name}.ogg` }, ctx);
        if (!promote.ok) { return false; }
        return existsSync(join(ctx.repoRoot, 'public', 'assets', 'audio', `${name}.ogg`)) && readFileSync(join(ctx.repoRoot, 'docs', 'AI_LOG.md'), 'utf8').includes(name);
      }), { numRuns: 5 });
    } finally {
      if (prev !== undefined) process.env.ELEVENLABS_API_KEY = prev;
    }
  });

  it('AssetLoader reloads cached textures on asset change events with cache busting', async () => {
    const loaded: string[] = [];
    const fakeFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('manifest.json')) {
        return new Response(JSON.stringify({ schemaVersion: 1, assets: [{ id: 'test_sprite', kind: 'image', path: './assets/art/test.png', tags: [] }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ schemaVersion: 1, id: 'test_atlas', image: './assets/art/test.png', width: 16, height: 16, padding: 0, frames: { a: { x: 0, y: 0, w: 16, h: 16, pivotX: 0.5, pivotY: 0.5 } } }), { status: 200 });
    }) as typeof fetch;
    const loader = new AssetLoader({
      manifestUrl: './assets/manifest.json',
      fetchImpl: fakeFetch,
      loadImageImpl: async (url) => {
        loaded.push(url);
        return { src: url } as unknown as HTMLImageElement;
      },
    });
    await loader.loadManifest();
    await loader.loadAtlas('./assets/art/test_atlas.json');
    const events: string[] = [];
    loader.onReload((ev) => events.push(ev.file));
    await loader.handleAssetChange({ file: 'public/assets/art/test.png', kind: 'image', timestamp: 12345 });
    if (events.length !== 1 || loaded.length !== 2 || !loaded[1].includes('?v=')) throw new Error('asset reload did not refresh');
  });
});

describe('audio filter chain properties', () => {
  it('a positive fadeOutSeconds always adds a fade-out, with or without an explicit start', async () => {
    await check('audio.fadeOut', fc.property(fc.double({ min: 0.01, max: 10, noNaN: true }), fc.option(fc.double({ min: 0, max: 60, noNaN: true }), { nil: undefined }), (fade, start) => {
      const chain = buildAudioFilterChain({
        trimSilence: false, silenceThresholdDb: -45, normalizeLoudness: false, targetLufs: -16, truePeakDb: -1.5, lra: 11,
        fadeInSeconds: 0, fadeOutSeconds: fade, ...(start !== undefined ? { fadeOutStartSeconds: start } : {}),
      });
      return chain.some((f) => f.startsWith('afade=t=out') || f.startsWith('afade=t=in')) && (start !== undefined || (chain.includes('areverse')));
    }));
  });

  it('fadeOutSeconds of 0 never adds a fade-out', async () => {
    await check('audio.noFadeOut', fc.property(fc.boolean(), (trim) => {
      const chain = buildAudioFilterChain({ trimSilence: trim, silenceThresholdDb: -45, normalizeLoudness: false, targetLufs: -16, truePeakDb: -1.5, lra: 11, fadeInSeconds: 0, fadeOutSeconds: 0 });
      return !chain.some((f) => f.includes('afade') || f === 'areverse');
    }));
  });
});

describe('painterly art pipeline properties', () => {
  it('resizeImage preserves dimensions, determinism, and solid colors across nearest, bilinear, and lanczos', async () => {
    await check(
      'art.resizeImage.filters',
      fc.property(
        fc.integer({ min: 4, max: 32 }),
        fc.integer({ min: 4, max: 32 }),
        fc.integer({ min: 4, max: 32 }),
        fc.integer({ min: 4, max: 32 }),
        fc.constantFrom<'nearest' | 'bilinear' | 'lanczos'>('nearest', 'bilinear', 'lanczos'),
        fc.integer({ min: 0, max: 255 }),
        fc.integer({ min: 0, max: 255 }),
        fc.integer({ min: 0, max: 255 }),
        (sw, sh, tw, th, filter, r, g, b) => {
          const img = createBlankImage(sw, sh);
          for (let i = 0; i < sw * sh; i++) {
            img.data[i * 4] = r;
            img.data[i * 4 + 1] = g;
            img.data[i * 4 + 2] = b;
            img.data[i * 4 + 3] = 255;
          }
          const out1 = resizeImage(img, { width: tw, height: th, trim: false, padMode: 'center', filter });
          const out2 = resizeImage(img, { width: tw, height: th, trim: false, padMode: 'center', filter });
          if (out1.width !== tw || out1.height !== th) return false;
          for (let i = 0; i < out1.data.length; i++) {
            if (out1.data[i] !== out2.data[i]) return false;
          }
          let opaqueCount = 0;
          for (let i = 0; i < tw * th; i++) {
            const idx = i * 4;
            if (out1.data[idx + 3] === 0) continue;
            opaqueCount++;
            if (
              Math.abs(out1.data[idx] - r) > 1 ||
              Math.abs(out1.data[idx + 1] - g) > 1 ||
              Math.abs(out1.data[idx + 2] - b) > 1
            ) {
              return false;
            }
          }
          return opaqueCount > 0;
        },
      ),
      { numRuns: 40 },
    );
  });

  it('checkImageConsistency stays strict for indexed presets while accepting in-gamut shades and rejecting off-gamut colors for painterly presets', async () => {
    const basePreset = {
      schemaVersion: 1 as const,
      id: 'prop_painterly_test',
      name: 'Prop Painterly Test',
      palette: ['#101010', '#804020', '#D09050'],
      gridSize: 1,
      targetResolutions: { part: { width: 64, height: 64 } },
      referenceImages: [],
      promptTemplate: '{subject}',
      requiredSlots: ['subject'],
      negativeConstraints: [],
      backgroundMode: 'transparent' as const,
      seedPolicy: { mode: 'required' as const },
      defaultDither: 'none' as const,
    };
    const indexedPreset = StylePresetSchema.parse({ ...basePreset, paletteMode: 'indexed' });
    const painterlyPreset = StylePresetSchema.parse({ ...basePreset, paletteMode: 'painterly', painterlyTolerance: 60 });

    await check(
      'art.check.painterlyVsIndexed',
      fc.property(
        fc.integer({ min: 8, max: 16 }),
        fc.integer({ min: 5, max: 20 }),
        (size, delta) => {
          const nearImg = createBlankImage(size, size);
          for (let y = 2; y < size - 2; y++) {
            for (let x = 2; x < size - 2; x++) {
              const i = (y * size + x) * 4;
              nearImg.data[i] = 0x80 + delta;
              nearImg.data[i + 1] = 0x40 + delta;
              nearImg.data[i + 2] = 0x20 + delta;
              nearImg.data[i + 3] = 255;
            }
          }
          const idxRes = checkImageConsistency(nearImg, indexedPreset);
          const pntRes = checkImageConsistency(nearImg, painterlyPreset);

          const farImg = createBlankImage(size, size);
          for (let y = 2; y < size - 2; y++) {
            for (let x = 2; x < size - 2; x++) {
              const i = (y * size + x) * 4;
              farImg.data[i] = 0;
              farImg.data[i + 1] = 255;
              farImg.data[i + 2] = 255;
              farImg.data[i + 3] = 255;
            }
          }
          const farRes = checkImageConsistency(farImg, painterlyPreset);
          return !idxRes.passed && pntRes.passed && !farRes.passed;
        },
      ),
      { numRuns: 30 },
    );
  });
});
