import { z } from 'zod';
import type { RgbaImage } from './png.ts';

const coordinate = z.number().min(-4096).max(8192);
const position = z.number().min(0).max(8192);

export const ShapeMaskSchema = z.strictObject({
  shape: z.discriminatedUnion('type', [
    z.strictObject({
      type: z.literal('polygon'),
      points: z.array(z.strictObject({ x: coordinate, y: coordinate })).min(3).max(512),
    }),
    z.strictObject({
      type: z.literal('ellipse'),
      cx: position,
      cy: position,
      rx: z.number().positive().max(4096),
      ry: z.number().positive().max(4096),
    }),
  ]),
  keep: z.enum(['inside', 'outside']).default('inside'),
  feather: z.number().min(0).max(64).default(3)
    .describe('Width in pixels over which each selected region fades beyond the boundary.'),
}).describe('Keeps the inside or outside of a polygon or ellipse without changing the canvas size. Coordinates are pixels after resizing.');

export type ShapeMask = z.infer<typeof ShapeMaskSchema>;

function signedDistance(shape: ShapeMask['shape'], x: number, y: number, feather: number): number {
  if (shape.type === 'ellipse') {
    const nx = (x - shape.cx) / shape.rx;
    const ny = (y - shape.cy) / shape.ry;
    const k0 = Math.hypot(nx, ny);
    const k1 = Math.hypot(nx / shape.rx, ny / shape.ry);
    if (k1 === 0) return Math.min(shape.rx, shape.ry);
    return k0 * (1 - k0) / k1;
  }

  const pts = shape.points;
  let inside = false;
  let minSq = Infinity;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[j]!;
    const b = pts[i]!;
    if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
    if (feather > 0) {
      const vx = b.x - a.x;
      const vy = b.y - a.y;
      const len = vx * vx + vy * vy;
      const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * vx + (y - a.y) * vy) / len));
      const dx = x - (a.x + t * vx);
      const dy = y - (a.y + t * vy);
      const sq = dx * dx + dy * dy;
      if (sq < minSq) minSq = sq;
    }
  }
  if (feather === 0) return inside ? 1 : -1;
  const distance = Math.sqrt(minSq);
  return inside ? distance : -distance;
}

/** Keep one side of a shape and fade into the other side so complementary parts overlap at the cut. */
export function applyShapeMask(img: RgbaImage, mask: ShapeMask): RgbaImage {
  const data = img.data.slice();
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      const alpha = data[i + 3]!;
      if (alpha === 0) continue;
      const d = signedDistance(mask.shape, x + 0.5, y + 0.5, mask.feather);
      const kept = mask.keep === 'inside' ? d : -d;
      if (kept >= 0) continue;
      const weight = mask.feather > 0 ? Math.max(0, 1 + kept / mask.feather) : 0;
      const next = Math.round(alpha * weight);
      if (next === 0) {
        data[i] = 0;
        data[i + 1] = 0;
        data[i + 2] = 0;
        data[i + 3] = 0;
      } else {
        data[i + 3] = next;
      }
    }
  }
  return { width: img.width, height: img.height, data };
}
