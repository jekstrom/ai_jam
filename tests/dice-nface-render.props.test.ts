import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import {
  BucketManager,
  MAX_LIVE_POLY_BUCKETS,
  RESHAPE_GLINT_SECONDS,
  RESHAPE_MORPH_SECONDS,
  sampleReshapeMorph,
} from '../src/dice/bucketManager.ts';
import { GEOMETRY_FACE_CUTOFF, SPHERE_FACE_BUCKET } from '../src/dice/handoff.ts';
import { encodeBigNumGlyphs, GLYPH_DIGIT0, MAX_LABEL_GLYPHS } from '../src/dice/diceAtlas.ts';
import { formatBigNum } from '../src/game/core/bigNum.ts';

const faceArb = fc.oneof(
  fc.integer({ min: 2, max: GEOMETRY_FACE_CUTOFF }),
  fc.constant(SPHERE_FACE_BUCKET),
  fc.integer({ min: GEOMETRY_FACE_CUTOFF + 1, max: 5000 }),
);

function replay(faces: readonly number[], visible: readonly number[]): number[] {
  const manager = new BucketManager();
  const slots: number[] = [];
  for (let i = 0; i < faces.length; i++) {
    const marks = new Uint8Array(manager.slotCount + 1);
    for (const slot of visible) if (slot >= 0 && slot < marks.length) marks[slot] = 1;
    manager.setVisibleSlots(marks);
    slots.push(manager.assign(faces[i]));
  }
  return slots;
}

function decodeGlyphs(codes: Uint8Array, count: number): string {
  const glyphs = ['', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.', 'e', '+', '-', 'K', 'M', 'B', 'T', 'Q', 'a', 'i', 'S', 'x', 'p', 'O', 'c', 'N', 'o', 'D'];
  let text = '';
  for (let i = 0; i < count; i++) text += glyphs[codes[i]] ?? '?';
  return text;
}

describe('n-face bucket manager and reshape morph', () => {
  it('assigns the same slots for the same sequence of face counts and visibility', async () => {
    await check('bucket.deterministic', fc.property(fc.array(faceArb, { minLength: 1, maxLength: 80 }), fc.array(fc.nat({ max: 40 }), { maxLength: 12 }), (faces, visible) => {
      expect(replay(faces, visible)).toEqual(replay(faces, visible));
    }));
  });

  it('never keeps more live polyhedral buckets than the chosen cap', async () => {
    await check('bucket.cap', fc.property(fc.array(faceArb, { minLength: 1, maxLength: 120 }), fc.boolean(), (faces, markVisible) => {
      const manager = new BucketManager();
      for (const face of faces) {
        if (markVisible) {
          const marks = new Uint8Array(Math.max(1, manager.slotCount));
          marks.fill(1);
          manager.setVisibleSlots(marks);
        }
        manager.assign(face);
        expect(manager.livePolyBuckets).toBeLessThanOrEqual(MAX_LIVE_POLY_BUCKETS);
      }
    }));
  });

  it('sends face counts above the geometry cutoff, and the sphere bucket, to one sphere slot', async () => {
    await check('bucket.sphere', fc.property(
      fc.array(fc.integer({ min: GEOMETRY_FACE_CUTOFF + 1, max: 1_000_000 }), { minLength: 1, maxLength: 40 }),
      (faces) => {
        const manager = new BucketManager();
        const sphere = manager.assign(SPHERE_FACE_BUCKET);
        expect(manager.isSphereSlot(sphere)).toBe(true);
        for (const face of faces) {
          const slot = manager.assign(face);
          expect(slot).toBe(sphere);
          expect(manager.isSphereSlot(slot)).toBe(true);
        }
        expect(manager.livePolyBuckets).toBe(0);
      },
    ));
  });

  it('keeps reshape morph blend, midpoint swap, and landing glint inside their time bounds', async () => {
    await check('morph.bounds', fc.property(fc.double({ min: -1, max: RESHAPE_MORPH_SECONDS + RESHAPE_GLINT_SECONDS + 1, noNaN: true }), (age) => {
      const sample = sampleReshapeMorph(age);
      expect(sample.sphereBlend).toBeGreaterThanOrEqual(0);
      expect(sample.sphereBlend).toBeLessThanOrEqual(1);
      expect(sample.glint).toBeGreaterThanOrEqual(0);
      expect(sample.glint).toBeLessThanOrEqual(1);
      if (age < RESHAPE_MORPH_SECONDS * 0.5) expect(sample.useDestination).toBe(false);
      if (age >= RESHAPE_MORPH_SECONDS * 0.5) expect(sample.useDestination).toBe(true);
      if (age >= RESHAPE_MORPH_SECONDS + RESHAPE_GLINT_SECONDS) {
        expect(sample.done).toBe(true);
        expect(sample.sphereBlend).toBe(0);
        expect(sample.glint).toBe(0);
      } else {
        expect(sample.done).toBe(false);
      }
      if (age >= RESHAPE_MORPH_SECONDS && age < RESHAPE_MORPH_SECONDS + RESHAPE_GLINT_SECONDS) {
        expect(sample.glint).toBeGreaterThan(0);
        expect(sample.sphereBlend).toBe(0);
      }
      if (age <= 0) expect(sample.sphereBlend).toBe(0);
    }));
  });

  it('encodes sphere labels with the same text as the shared big-number formatter', async () => {
    await check('label.formatter', fc.property(
      fc.double({ min: 1, max: 9.99, noNaN: true }),
      fc.integer({ min: 0, max: 40 }),
      (mantissa, exp10) => {
        const out = new Uint8Array(MAX_LABEL_GLYPHS);
        const count = encodeBigNumGlyphs(mantissa, exp10, out, 0);
        expect(decodeGlyphs(out, count)).toBe(formatBigNum({ mantissa, exp10 }, 2));
        expect(out[0]).toBeGreaterThanOrEqual(GLYPH_DIGIT0 - 1);
      },
    ));
  });
});
