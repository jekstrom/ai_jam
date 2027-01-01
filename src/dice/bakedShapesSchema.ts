import { z } from 'zod';

/**
 * Compact schema for pre-baked unit-scale N-face die geometry.
 * Each shape stores unique rounded vertex positions and CCW vertex index loops per face,
 * which expand into DieShapeGeometry typed arrays at load time.
 */
export const BakedDieShapeSchema = z
  .strictObject({
    faces: z.number().int().min(2).max(1000),
    /** Flat unique vertex positions [x0, y0, z0, ...], length divisible by 3. */
    vertices: z.array(z.number().finite()).min(12),
    /** Numbered face polygon loops (CCW around outward face normal), length === faces. */
    faceLoops: z.array(z.array(z.number().int().min(0)).min(3)).min(2),
    /** Non-numbered bevel/rim/end-cap loops (used by N=2 coin and N=3 prism). */
    extraLoops: z.array(z.array(z.number().int().min(0)).min(3)).default([]),
    /** Face value 1..N for each numbered face, length === faces. */
    faceValues: z.array(z.number().int().min(1)).min(2),
    /** Optional explicit snap normals (flat length === faces*3); used for d4 apex alignment. */
    faceNormals: z.array(z.number().finite()).optional(),
  })
  .refine((s) => s.vertices.length % 3 === 0, {
    message: 'vertices length must be a multiple of 3',
    path: ['vertices'],
  })
  .refine((s) => s.faceLoops.length === s.faces && s.faceValues.length === s.faces, {
    message: 'faceLoops and faceValues must each have length === faces',
    path: ['faceLoops'],
  })
  .refine((s) => s.faceNormals === undefined || s.faceNormals.length === s.faces * 3, {
    message: 'faceNormals length must be faces * 3 when provided',
    path: ['faceNormals'],
  });

export type BakedDieShape = z.infer<typeof BakedDieShapeSchema>;

export const BakedDiceShapesSchema = z.strictObject({
  schemaVersion: z.literal(1),
  geometryCutoff: z.number().int().min(4).max(1000),
  shapes: z.array(BakedDieShapeSchema).min(1),
});

export type BakedDiceShapes = z.infer<typeof BakedDiceShapesSchema>;
