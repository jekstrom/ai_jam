import bakedData from './bakedShapes.json' with { type: 'json' };
import type { BakedDieShape } from './bakedShapesSchema.ts';
import { registerPrebakedShapes } from './nFaceGeometry.ts';

let loaded = false;

/** Registers the build-time pre-baked die shapes once (idempotent). */
export function ensurePrebakedShapesLoaded(): void {
  if (loaded) return;
  loaded = true;
  const shapes = (bakedData as { shapes?: readonly BakedDieShape[] }).shapes;
  if (Array.isArray(shapes) && shapes.length > 0) {
    registerPrebakedShapes(shapes);
  }
}

ensurePrebakedShapesLoaded();
