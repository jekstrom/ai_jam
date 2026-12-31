/**
 * E2E: art and audio promoted by the toolchain load by manifest id at runtime,
 * both from the Vite dev server and from the packaged release ZIP served statically.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, preview, type ViteDevServer, type PreviewServer } from 'vite';
import { chromium, type Browser, type Page } from 'playwright-core';
import { createDefaultToolContext, createDefaultToolRegistry } from '../tools/core/index.ts';
import { writePngFile } from '../tools/assets/png.ts';

const repo = resolve(new URL('..', import.meta.url).pathname);

/** Minimal 16-bit mono PCM WAV of a 440 Hz sine, so tests do not depend on ffmpeg being installed. */
function sineWav(seconds: number, sampleRate = 22050): Buffer {
  const n = Math.round(seconds * sampleRate);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 12000), 44 + i * 2);
  return buf;
}


let root = '';
let browser: Browser;
let dev: ViteDevServer | undefined;
let prev: PreviewServer | undefined;

function findChrome(): string | undefined {
  if (process.env.CHROME_PATH === 'playwright') return undefined;
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (existsSync(p)) return p;
  }
  return undefined;
}

async function loadById(page: Page, url: string, loaderModule: string): Promise<Record<string, unknown>> {
  await page.goto(url);
  return page.evaluate(async (modUrl) => {
    // Load the module through a script tag so the test transform cannot rewrite the import.
    const loaderMod = await new Promise<Record<string, unknown>>((done, fail) => {
      (window as unknown as Record<string, unknown>).__probeDone = done;
      const s = document.createElement('script');
      s.type = 'module';
      s.textContent = `import * as m from ${JSON.stringify(modUrl)}; window.__probeDone(m);`;
      s.onerror = () => fail(new Error('probe load failed'));
      document.head.appendChild(s);
    });
    const loader = new (loaderMod.AssetLoader as new () => import('../src/assets/loader.ts').AssetLoader)();
    const manifest = await loader.loadManifest();
    const img = await loader.loadImage('e2e_icon');
    const atlas = await loader.loadAtlas('e2e_atlas_data');
    const audioEntry = loader.getEntry('e2e_sound');
    const audio = await fetch(audioEntry!.path);
    return {
      ids: manifest.assets.map((a: { id: string }) => a.id),
      icon: [img.naturalWidth, img.naturalHeight],
      atlasImage: [atlas.image.naturalWidth, atlas.image.naturalHeight],
      audioOk: audio.ok,
      audioType: audio.headers.get('content-type'),
      audioBytes: (await audio.arrayBuffer()).byteLength,
    };
  }, loaderModule);
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'aijam-manifest-e2e-'));
  for (const f of readdirSync(repo)) {
    if (['node_modules', '.git', 'dist', 'dist-zip', 'captures', 'test-failures'].includes(f)) continue;
    cpSync(join(repo, f), join(root, f), { recursive: true });
  }
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'));
  const registry = createDefaultToolRegistry();
  const ctx = createDefaultToolContext({ repoRoot: root });
  mkdirSync(join(root, '.staging', 'art'), { recursive: true });
  mkdirSync(join(root, '.staging', 'audio'), { recursive: true });
  const px = (w: number, h: number) => ({ width: w, height: h, data: new Uint8Array(w * h * 4).fill(200) });
  writePngFile(join(root, '.staging', 'art', 'icon.png'), px(8, 8));
  writePngFile(join(root, '.staging', 'art', 'sheet.png'), px(16, 8));
  writeFileSync(join(root, '.staging', 'art', 'sheet.json'), JSON.stringify({
    schemaVersion: 1, id: 'e2e_atlas', image: '.staging/art/sheet.png', width: 16, height: 8,
    frames: { a: { x: 0, y: 0, w: 8, h: 8 } },
  }));
  writeFileSync(join(root, '.staging', 'audio', 'sound.wav'), sineWav(0.5));
  const calls: Array<[string, Record<string, unknown>]> = [
    ['art.promote', { id: 'e2e_icon', sourcePath: '.staging/art/icon.png', recordAiLog: false }],
    ['art.promote', { id: 'e2e_atlas_image', sourcePath: '.staging/art/sheet.png', targetPath: 'public/assets/art/sheet.png', recordAiLog: false }],
    ['art.promote', { id: 'e2e_atlas_data', sourcePath: '.staging/art/sheet.json', kind: 'data', recordAiLog: false }],
    ['audio.promote', { id: 'e2e_sound', sourcePath: '.staging/audio/sound.wav', recordAiLog: false }],
  ];
  for (const [name, input] of calls) {
    const r = await registry.invoke(name, input, ctx);
    if (!r.ok) throw new Error(`${name} failed: ${JSON.stringify(r)}`);
  }
  browser = await chromium.launch({ executablePath: findChrome(), args: ['--no-sandbox'] });
}, 120_000);

afterAll(async () => {
  await dev?.close();
  await prev?.httpServer.close();
  await browser?.close();
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('runtime asset manifest', () => {
  it('promoted art, atlas and audio load by id from the dev server', async () => {
    dev = await createServer({ root, configFile: join(root, 'vite.config.ts'), server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
    await dev.listen();
    const addr = dev.httpServer!.address() as { port: number };
    const page = await browser.newPage();
    const res = await loadById(page, `http://127.0.0.1:${addr.port}/`, '/src/assets/loader.ts');
    expect(res.ids).toEqual(expect.arrayContaining(['e2e_icon', 'e2e_atlas_data', 'e2e_sound']));
    expect(res.icon).toEqual([8, 8]);
    expect(res.atlasImage).toEqual([16, 8]);
    expect(res.audioOk).toBe(true);
    expect(res.audioBytes as number).toBeGreaterThan(0);
    await page.close();
  });

  it('promoted art, atlas and audio load by id from the built release ZIP', async () => {
    const registry = createDefaultToolRegistry();
    const packed = await registry.invoke('build.package', {}, createDefaultToolContext({ repoRoot: root }));
    expect(packed.ok, JSON.stringify(packed)).toBe(true);
    const zip = (packed as unknown as { data: { absolutePath: string; sha256: string; bytes: number } }).data;
    expect(zip.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(zip.bytes).toBeGreaterThan(0);
    const out = join(root, 'unzipped');
    mkdirSync(out, { recursive: true });
    execFileSync('unzip', ['-q', '-o', zip.absolutePath, '-d', out]);
    expect(existsSync(join(out, 'assets', 'manifest.json'))).toBe(true);
    // Bundle the runtime loader as a standalone module inside the extracted ZIP so the page can use it.
    execFileSync(join(repo, 'node_modules', '.bin', 'esbuild'), [join(root, 'src', 'assets', 'loader.ts'), '--bundle', '--format=esm', `--outfile=${join(out, 'loader-probe.js')}`], { cwd: root });
    prev = await preview({ root, configFile: join(root, 'vite.config.ts'), preview: { port: 0, host: '127.0.0.1' }, logLevel: 'error', build: { outDir: out } });
    const addr = prev.httpServer.address() as { port: number };
    const page = await browser.newPage();
    const res = await loadById(page, `http://127.0.0.1:${addr.port}/`, './loader-probe.js');
    expect(res.ids).toEqual(expect.arrayContaining(['e2e_icon', 'e2e_atlas_data', 'e2e_sound']));
    expect(res.icon).toEqual([8, 8]);
    expect(res.atlasImage).toEqual([16, 8]);
    expect(res.audioOk).toBe(true);
    expect(res.audioBytes as number).toBeGreaterThan(0);
    await page.close();
  });
});
