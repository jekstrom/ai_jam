import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import {
  BLANK_CELL,
  FACE_UV_STRIDE,
  computeFaceLabelFrames,
  createGeometryForBucket,
  faceLabelEnvelope,
  getFaceFrameTexture,
} from '../src/dice/diceAtlas.ts';
import { getDieShape } from '../src/dice/polyhedra.ts';

type Vec = readonly [number, number, number];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

describe('dice face labels', () => {
  it('fits one rotated label inside every face and stores outward, non-mirrored axes', async () => {
    await check('dice.face-label-layout', fc.property(
      fc.integer({ min: 2, max: 100 }),
      fc.double({ min: 0, max: Math.PI * 2, noNaN: true }),
      (n, angle) => {
        const shape = getDieShape(n);
        const frames = computeFaceLabelFrames(n);
        expect(frames).toHaveLength(shape.faceValues.length);
        const geometry = createGeometryForBucket(n, 0.52);
        const data = getFaceFrameTexture().image.data as Uint8Array;
        const uvs = geometry.getAttribute('uv');

        frames.forEach((f, i) => {
          const u: Vec = [f.ux, f.uy, f.uz];
          const v: Vec = [f.vx, f.vy, f.vz];
          const normal = cross(u, v);
          const center: Vec = [f.cx, f.cy, f.cz];
          expect(Math.hypot(...u)).toBeCloseTo(1, 4);
          expect(Math.hypot(...v)).toBeCloseTo(1, 4);
          expect(dot(u, v)).toBeCloseTo(0, 4);
          expect(dot(normal, center)).toBeGreaterThan(0);
          expect(f.size).toBeGreaterThan(0);
          expect(f.size).toBeLessThanOrEqual(f.inradius);

          const points = new Map<string, readonly [number, number]>();
          for (let k = 0; k < shape.faceIndex.length; k++) {
            if (shape.faceIndex[k] !== i) continue;
            const d: Vec = [
              shape.positions[k * 3] - f.cx,
              shape.positions[k * 3 + 1] - f.cy,
              shape.positions[k * 3 + 2] - f.cz,
            ];
            expect(Math.abs(dot(d, normal))).toBeLessThan(1e-4);
            const point = [dot(d, u), dot(d, v)] as const;
            points.set(point.map((x) => x.toFixed(6)).join(','), point);
          }
          const polygon = [...points.values()].sort((a, b) => Math.atan2(a[1], a[0]) - Math.atan2(b[1], b[0]));
          const value = shape.faceValues[i];
          const [hw, hh] = faceLabelEnvelope(value);
          for (const sx of [-1, 1]) {
            for (const sy of [-1, 1]) {
              const x = sx * hw * f.size;
              const y = sy * hh * f.size;
              const rx = x * Math.cos(angle) - y * Math.sin(angle);
              const ry = x * Math.sin(angle) + y * Math.cos(angle);
              for (let k = 0; k < polygon.length; k++) {
                const a = polygon[k];
                const b = polygon[(k + 1) % polygon.length];
                const ex = b[0] - a[0], ey = b[1] - a[1];
                const len = Math.hypot(ex, ey);
                if (len < 1e-5) continue;
                let ax = ey / len, ay = -ex / len;
                let distance = ax * a[0] + ay * a[1];
                if (distance < 0) {
                  ax = -ax; ay = -ay; distance = -distance;
                }
                expect(ax * rx + ay * ry).toBeLessThanOrEqual(distance + 1e-4);
              }
            }
          }

          const cell = value - 1;
          const offset = (n * 200 + cell * 2) * 4;
          for (let k = 0; k < 3; k++) {
            expect(data[offset + k] / 255 * 2 - 1).toBeCloseTo(u[k], 1);
            expect(data[offset + 4 + k] / 255 * 2 - 1).toBeCloseTo(v[k], 1);
          }
        });

        const cells = new Set<number>();
        for (let k = 0; k < uvs.count; k++) {
          const cell = Math.floor(uvs.getX(k) / FACE_UV_STRIDE);
          expect(Number.isFinite(uvs.getX(k))).toBe(true);
          expect(Number.isFinite(uvs.getY(k))).toBe(true);
          if (cell !== BLANK_CELL) cells.add(cell);
        }
        expect([...cells].sort((a, b) => a - b)).toEqual(
          [...new Set(Array.from(shape.faceValues, (v) => v - 1))].sort((a, b) => a - b),
        );
        geometry.dispose();
      },
    ));
  });
});
