import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import * as fc from 'fast-check';
import { applyShapeMask, ShapeMaskSchema, type ShapeMask } from '../tools/assets/shapeMask.ts';
import { decodePng, encodePng, type RgbaImage } from '../tools/assets/png.ts';
import { createDefaultToolContext, createDefaultToolRegistry } from '../tools/core/index.ts';
import { check, checkAsync } from './support/params.ts';

const imageArb: fc.Arbitrary<RgbaImage> = fc
  .tuple(fc.integer({ min: 1, max: 20 }), fc.integer({ min: 1, max: 20 }))
  .chain(([width, height]) =>
    fc.uint8Array({ minLength: width * height * 4, maxLength: width * height * 4 }).map((bytes) => ({
      width,
      height,
      data: new Uint8Array(bytes),
    })),
  );

const polygonArb = fc
  .tuple(
    fc.integer({ min: 0, max: 8 }),
    fc.integer({ min: 0, max: 8 }),
    fc.integer({ min: 2, max: 12 }),
    fc.integer({ min: 2, max: 12 }),
  )
  .map(([x, y, w, h]): ShapeMask['shape'] => ({
    type: 'polygon',
    points: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
  }));

const ellipseArb = fc
  .tuple(
    fc.integer({ min: 0, max: 20 }),
    fc.integer({ min: 0, max: 20 }),
    fc.integer({ min: 1, max: 10 }),
    fc.integer({ min: 1, max: 10 }),
  )
  .map(([cx, cy, rx, ry]): ShapeMask['shape'] => ({ type: 'ellipse', cx, cy, rx, ry }));

function equal(a: RgbaImage, b: RgbaImage): boolean {
  return a.width === b.width && a.height === b.height && Buffer.from(a.data).equals(Buffer.from(b.data));
}

describe('shape mask properties', () => {
  it('preserves the canvas and source while partitioning hard masks between complementary outputs', async () => {
    await check('shapeMask.hard', fc.property(imageArb, fc.oneof(polygonArb, ellipseArb), (img, shape) => {
      const original = { ...img, data: img.data.slice() };
      const inside = applyShapeMask(img, { shape, keep: 'inside', feather: 0 });
      const outside = applyShapeMask(img, { shape, keep: 'outside', feather: 0 });
      if (!equal(img, original)) return false;
      if (!equal(inside, applyShapeMask(img, { shape, keep: 'inside', feather: 0 }))) return false;
      for (const out of [inside, outside]) {
        if (out.width !== img.width || out.height !== img.height) return false;
      }
      for (let y = 0; y < img.height; y++) {
        for (let x = 0; x < img.width; x++) {
          const i = (y * img.width + x) * 4;
          const px = x + 0.5;
          const py = y + 0.5;
          const selected = shape.type === 'polygon'
            ? px >= shape.points[0]!.x && px < shape.points[1]!.x && py >= shape.points[0]!.y && py < shape.points[3]!.y
            : ((px - shape.cx) / shape.rx) ** 2 + ((py - shape.cy) / shape.ry) ** 2 <= 1;
          const kept = selected ? inside : outside;
          const dropped = selected ? outside : inside;
          for (let c = 0; c < 4; c++) {
            if (kept.data[i + c] !== img.data[i + c]) return false;
            if (img.data[i + 3] !== 0 && dropped.data[i + c] !== 0) return false;
          }
        }
      }
      return true;
    }));
  });

  it('feathers alpha without increasing it and restores opaque pixels when complementary parts overlap', async () => {
    await check('shapeMask.feather', fc.property(
      imageArb,
      fc.oneof(polygonArb, ellipseArb),
      fc.integer({ min: 1, max: 6 }),
      (img, shape, feather) => {
        const inside = applyShapeMask(img, { shape, keep: 'inside', feather });
        const outside = applyShapeMask(img, { shape, keep: 'outside', feather });
        for (let i = 0; i < img.data.length; i += 4) {
          const a = img.data[i + 3]!;
          for (const out of [inside, outside]) {
            const alpha = out.data[i + 3]!;
            if (alpha > a) return false;
            if (a === 0 || alpha > 0) {
              for (let c = 0; c < 3; c++) if (out.data[i + c] !== img.data[i + c]) return false;
            }
          }
          const f = outside.data[i + 3]! / 255;
          const b = inside.data[i + 3]! / 255;
          if (a > 0 && f === 0 && b === 0) return false;
          if (a === 255 && Math.abs(f + b - f * b - 1) > 1e-9) return false;
        }
        return true;
      },
    ));
  });

  it('runs through art.process and rejects invalid mask options', async () => {
    const registry = createDefaultToolRegistry();
    await checkAsync('shapeMask.tool', fc.asyncProperty(
      polygonArb,
      fc.integer({ min: 2, max: 3 }),
      fc.constantFrom(-1, 65),
      async (shape, feather, invalid) => {
        const dir = mkdtempSync(join(tmpdir(), 'shape-mask-'));
        try {
          mkdirSync(join(dir, '.staging', 'art'), { recursive: true });
          mkdirSync(join(dir, 'content'), { recursive: true });
          const ctx = createDefaultToolContext({ repoRoot: dir });
          const img: RgbaImage = { width: 12, height: 12, data: new Uint8Array(12 * 12 * 4).fill(255) };
          writeFileSync(join(dir, '.staging', 'art', 'in.png'), encodePng(img));
          const base = { inputPath: '.staging/art/in.png', outputPath: '.staging/art/out.png' };
          const mask = { shape, keep: 'outside' as const, feather };
          const dry = await registry.invoke('art.process', { ...base, mask, dryRun: true }, ctx);
          if (!dry.ok || existsSync(join(dir, base.outputPath))) return false;
          const badMasks = [
            { ...mask, unknown: true },
            { ...mask, feather: invalid },
            { ...mask, keep: 'both' },
            { shape: { ...shape, unknown: true } },
            { shape: { type: 'polygon', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] } },
            { shape: { type: 'ellipse', cx: 2, cy: 2, rx: 0, ry: 2 } },
            { shape: { type: 'ellipse', cx: 2, cy: 2, rx: 2, ry: 2, unknown: true } },
          ];
          for (const bad of badMasks) {
            if (ShapeMaskSchema.safeParse(bad).success) return false;
            const rejected = await registry.invoke('art.process', { ...base, mask: bad }, ctx);
            if (rejected.ok || rejected.error.code !== 'INVALID_INPUT' || existsSync(join(dir, base.outputPath))) return false;
          }
          const result = await registry.invoke('art.process', { ...base, mask }, ctx);
          if (!result.ok) return false;
          const saved = decodePng(new Uint8Array(readFileSync(join(dir, base.outputPath))));
          return equal(saved, applyShapeMask(img, mask));
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    ), { numRuns: 8 });
  });
});
