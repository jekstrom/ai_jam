import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import * as fc from 'fast-check';
import { despillEdges } from '../tools/assets/edgeDespill.ts';
import { createBlankImage, decodePng, encodePng, type RgbaImage } from '../tools/assets/png.ts';
import { createDefaultToolContext, createDefaultToolRegistry } from '../tools/core/index.ts';
import { check, checkAsync } from './support/params.ts';

const imageArb: fc.Arbitrary<RgbaImage> = fc
  .tuple(fc.integer({ min: 1, max: 16 }), fc.integer({ min: 1, max: 16 }))
  .chain(([width, height]) =>
    fc.uint8Array({ minLength: width * height * 4, maxLength: width * height * 4 }).map((bytes) => {
      const data = new Uint8Array(bytes);
      for (let p = 0; p < width * height; p++) {
        const i = p * 4;
        if (p % 3 === 0) {
          data[i] = 100;
          data[i + 1] = 230;
          data[i + 2] = 120;
        }
        if (p % 7 === 0) data[i + 3] = 0;
      }
      return { width, height, data };
    }),
  );

function green(r: number, g: number, b: number): boolean {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (delta < 8 || delta / max < 0.2) return false;
  let hue: number;
  if (max === r) hue = 60 * (((g - b) / delta) % 6);
  else if (max === g) hue = 60 * ((b - r) / delta + 2);
  else hue = 60 * ((r - g) / delta + 4);
  if (hue < 0) hue += 360;
  return hue >= 60 && hue <= 170;
}

function same(a: RgbaImage, b: RgbaImage): boolean {
  return a.width === b.width && a.height === b.height && Buffer.from(a.data).equals(Buffer.from(b.data));
}

function part(width: number, height: number, skin: number, lime: number): RgbaImage {
  const img = createBlankImage(width + 2, height + 2);
  for (let y = 1; y <= height; y++) {
    for (let x = 1; x <= width; x++) {
      const colour = x <= 2 ? [105, lime, 125, 255] : [skin, Math.floor(skin * 0.5), Math.floor(skin * 0.25), 255];
      img.data.set(colour, (y * img.width + x) * 4);
    }
  }
  return img;
}

describe('edge despill properties', () => {
  it('preserves size, alpha, transparent pixels and pixels outside the selected edge band', async () => {
    await check('despill.invariants', fc.property(imageArb, fc.integer({ min: 1, max: 6 }), fc.boolean(), (img, edgeWidth, remove) => {
      const original = { ...img, data: img.data.slice() };
      const opts = { edgeWidth, rimStrength: remove ? 0 : 0.7, rimColor: '#2F8C60' };
      const out = despillEdges(img, opts);
      if (!same(img, original) || !same(out, despillEdges(img, opts))) return false;
      if (!same(img, despillEdges(img, { enabled: false }))) return false;
      if (out.width !== img.width || out.height !== img.height) return false;
      for (let y = 0; y < img.height; y++) {
        for (let x = 0; x < img.width; x++) {
          const i = (y * img.width + x) * 4;
          if (out.data[i + 3] !== img.data[i + 3]) return false;
          let distance = Math.min(x + 1, y + 1, img.width - x, img.height - y);
          for (let yy = 0; yy < img.height; yy++) {
            for (let xx = 0; xx < img.width; xx++) {
              if (img.data[(yy * img.width + xx) * 4 + 3] === 0) {
                distance = Math.min(distance, Math.hypot(x - xx, y - yy));
              }
            }
          }
          const eligible = img.data[i + 3] !== 0 && distance <= edgeWidth &&
            green(img.data[i]!, img.data[i + 1]!, img.data[i + 2]!);
          if (!eligible) {
            for (let c = 0; c < 4; c++) if (out.data[i + c] !== img.data[i + c]) return false;
          }
        }
      }
      return true;
    }), { numRuns: 30 });
  });

  it('removes spill in overlap zones and keeps a darker rim elsewhere', async () => {
    await check('despill.zones', fc.property(
      fc.integer({ min: 12, max: 28 }),
      fc.integer({ min: 12, max: 28 }),
      fc.integer({ min: 140, max: 220 }),
      fc.integer({ min: 200, max: 255 }),
      (width, height, skin, lime) => {
        const img = part(width, height, skin, lime);
        const split = Math.floor(img.height / 2);
        const out = despillEdges(img, {
          edgeWidth: 3,
          rimStrength: 0.85,
          rimMaxBrightness: 0.48,
          overlapZones: [{ x: 0, y: 0, width: img.width, height: split }],
        });
        for (let y = 1; y <= height; y++) {
          for (let x = 1; x <= 2; x++) {
            const i = (y * img.width + x) * 4;
            const r = out.data[i]!, g = out.data[i + 1]!, b = out.data[i + 2]!;
            if (y < split) {
              if (!(r > g && g >= b)) return false;
              if (Math.abs(r - skin) > skin * 0.11) return false;
            } else if (!(g > r && g > b && g < lime && g > 0)) return false;
          }
          for (let x = 3; x <= width; x++) {
            const i = (y * img.width + x) * 4;
            for (let c = 0; c < 4; c++) if (out.data[i + c] !== img.data[i + c]) return false;
          }
        }
        return true;
      },
    ));
  });

  it('art.process applies edge despill through the registry and rejects invalid options', async () => {
    const registry = createDefaultToolRegistry();
    await checkAsync('despill.tool', fc.asyncProperty(
      fc.integer({ min: 12, max: 20 }),
      fc.integer({ min: 200, max: 255 }),
      fc.constantFrom(-1, 0, 65, 1.5),
      async (size, lime, invalid) => {
        const dir = mkdtempSync(join(tmpdir(), 'edge-despill-'));
        try {
          mkdirSync(join(dir, '.staging', 'art'), { recursive: true });
          mkdirSync(join(dir, 'content'), { recursive: true });
          const ctx = createDefaultToolContext({ repoRoot: dir });
          const img = part(size, size, 180, lime);
          writeFileSync(join(dir, '.staging', 'art', 'in.png'), encodePng(img));
          const base = { inputPath: '.staging/art/in.png', outputPath: '.staging/art/out.png' };
          const zone = { x: 0, y: 0, width: 4, height: size + 2 };
          const options = { edgeDespill: { edgeWidth: 4, overlapZones: [zone] } };
          const dry = await registry.invoke('art.process', { ...base, ...options, dryRun: true }, ctx);
          if (!dry.ok || existsSync(join(dir, base.outputPath))) return false;
          for (const bad of [
            { edgeWidth: invalid },
            { unknown: true },
            { overlapZones: [{ ...zone, unknown: true }] },
            { overlapZones: [{ ...zone, width: 0 }] },
            { rimStrength: 2 },
            { rimColor: 'green' },
          ]) {
            const rejected = await registry.invoke('art.process', { ...base, edgeDespill: bad }, ctx);
            if (rejected.ok || rejected.error.code !== 'INVALID_INPUT' || existsSync(join(dir, base.outputPath))) return false;
          }
          const result = await registry.invoke('art.process', { ...base, ...options }, ctx);
          if (!result.ok) return false;
          const saved = decodePng(new Uint8Array(readFileSync(join(dir, base.outputPath))));
          return same(saved, despillEdges(img, { edgeWidth: 4, overlapZones: [zone] }));
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    ), { numRuns: 8 });
  });
});
