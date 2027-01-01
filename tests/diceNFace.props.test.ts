import { beforeAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import { SeededRng } from '../src/engine/rng.ts';
import {
  BIG_ONE,
  compareBigNum,
  divBigNum,
  floorBigNum,
  formatBigNum,
  fromNumber,
  normalizeBigNum,
  toNumber,
  type BigNum,
} from '../src/game/core/bigNum.ts';
import { rollUniform } from '../src/game/core/diceRoll.ts';
import {
  DEFAULT_DIE_FACES,
  DieContentSchema,
  DieFacesSchema,
} from '../src/content/schemas.ts';
import {
  GEOMETRY_FACE_CUTOFF,
  HERO_DIE_CAP_MAX,
  SPHERE_FACE_BUCKET,
  facesToFaceBucket,
} from '../src/dice/handoff.ts';
import { BakedDiceShapesSchema } from '../src/dice/bakedShapesSchema.ts';
import bakedShapesJson from '../src/dice/bakedShapes.json' with { type: 'json' };
import '../src/dice/bakedShapesLoader.ts';
import {
  NON_FACE_INDEX,
  clearShapeLruCache,
  computeFaceUpQuatForShape,
  computeSphereUpQuat,
  generateDieShape,
  getDieShape,
  getShapeLruStats,
  readTopFaceForShape,
} from '../src/dice/nFaceGeometry.ts';
import {
  COLLIDER_BALL_CUTOFF,
  selectDieColliderSpec,
} from '../src/dice/colliderPolicy.ts';
import { DicePhysicsEngine } from '../src/dice/physicsCore.ts';

type Vec3 = readonly [number, number, number];
type Quat = readonly [number, number, number, number];
type DieShape = ReturnType<typeof generateDieShape>;

const quatArb: fc.Arbitrary<Quat> = fc
  .tuple(
    fc.double({ min: -1, max: 1, noNaN: true, noDefaultInfinity: true }),
    fc.double({ min: -1, max: 1, noNaN: true, noDefaultInfinity: true }),
    fc.double({ min: -1, max: 1, noNaN: true, noDefaultInfinity: true }),
    fc.double({ min: -1, max: 1, noNaN: true, noDefaultInfinity: true }),
  )
  .map(([x, y, z, w]): Quat => {
    const len = Math.hypot(x, y, z, w);
    if (len < 1e-6) {
      return [0, 0, 0, 1];
    }
    return [x / len, y / len, z / len, w / len];
  });

function getFaceNormal(shape: { faceNormals: Float32Array }, f: number): [number, number, number] {
  return [shape.faceNormals[f * 3], shape.faceNormals[f * 3 + 1], shape.faceNormals[f * 3 + 2]];
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function triangleArea(a: Vec3, b: Vec3, c: Vec3): number {
  const cr = cross3(sub3(b, a), sub3(c, a));
  return 0.5 * Math.hypot(cr[0], cr[1], cr[2]);
}

function rotateVecByQuat(v: Vec3, q: Quat): Vec3 {
  const [qx, qy, qz, qw] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

function readVertex(positions: Float32Array, vertexIndex: number): Vec3 {
  const base = vertexIndex * 3;
  const x = positions[base];
  const y = positions[base + 1];
  const z = positions[base + 2];
  if (x === undefined || y === undefined || z === undefined) {
    throw new Error(`Vertex index out of bounds: ${vertexIndex}`);
  }
  return [x, y, z];
}

interface WeldedMeshInfo {
  readonly weldIdByRawVertex: Map<number, number>;
  readonly vertexCount: number;
  readonly edgeCount: number;
  readonly triangleCount: number;
}

function verifyClosedWeldedMesh(shape: DieShape): WeldedMeshInfo {
  const { positions, indices } = shape;
  expect(indices.length % 3).toBe(0);
  const triangleCount = indices.length / 3;
  expect(triangleCount).toBeGreaterThanOrEqual(4);

  const keyToWeldId = new Map<string, number>();
  const weldIdByRawVertex = new Map<number, number>();
  let nextWeldId = 0;

  const getWeldId = (rawIdx: number): number => {
    const cached = weldIdByRawVertex.get(rawIdx);
    if (cached !== undefined) {
      return cached;
    }
    const [x, y, z] = readVertex(positions, rawIdx);
    const key = `${Math.round(x * 10000)},${Math.round(y * 10000)},${Math.round(z * 10000)}`;
    let wid = keyToWeldId.get(key);
    if (wid === undefined) {
      wid = nextWeldId;
      nextWeldId += 1;
      keyToWeldId.set(key, wid);
    }
    weldIdByRawVertex.set(rawIdx, wid);
    return wid;
  };

  const directedEdges = new Map<string, number>();
  const addDirectedEdge = (u: number, v: number): void => {
    const key = `${u}->${v}`;
    directedEdges.set(key, (directedEdges.get(key) ?? 0) + 1);
  };

  for (let t = 0; t < triangleCount; t += 1) {
    const i0 = indices[t * 3];
    const i1 = indices[t * 3 + 1];
    const i2 = indices[t * 3 + 2];
    if (i0 === undefined || i1 === undefined || i2 === undefined) {
      throw new Error(`Triangle index out of bounds: ${t}`);
    }
    const a = getWeldId(i0);
    const b = getWeldId(i1);
    const c = getWeldId(i2);
    expect(a).not.toBe(b);
    expect(b).not.toBe(c);
    expect(c).not.toBe(a);
    addDirectedEdge(a, b);
    addDirectedEdge(b, c);
    addDirectedEdge(c, a);
  }

  for (const [edgeKey, count] of directedEdges.entries()) {
    expect(count).toBe(1);
    const sep = edgeKey.indexOf('->');
    const u = edgeKey.slice(0, sep);
    const v = edgeKey.slice(sep + 2);
    expect(directedEdges.get(`${v}->${u}`)).toBe(1);
  }

  const vertexCount = nextWeldId;
  const edgeCount = directedEdges.size / 2;
  expect(vertexCount - edgeCount + triangleCount).toBe(2);

  return {
    weldIdByRawVertex,
    vertexCount,
    edgeCount,
    triangleCount,
  };
}

function collectFaceGeometry(
  shape: DieShape,
  weldIdByRawVertex: Map<number, number>,
): {
  readonly faceVertices: Vec3[][];
  readonly faceWeldedVerts: Set<number>[];
  readonly faceAreas: number[];
  readonly nonFaceTriangleCount: number;
} {
  const n = shape.faces;
  const faceVertices: Vec3[][] = Array.from({ length: n }, () => []);
  const faceWeldedVerts: Set<number>[] = Array.from(
    { length: n },
    () => new Set<number>(),
  );
  const faceAreas: number[] = Array.from({ length: n }, () => 0);
  let nonFaceTriangleCount = 0;

  const triCount = shape.indices.length / 3;
  for (let t = 0; t < triCount; t += 1) {
    const faceIdx = shape.faceIndex[shape.indices[t * 3]];
    if (faceIdx === undefined) {
      throw new Error(`Missing triangleFaceIndices entry at ${t}`);
    }
    if (faceIdx === NON_FACE_INDEX) {
      nonFaceTriangleCount += 1;
      continue;
    }
    expect(faceIdx).toBeGreaterThanOrEqual(0);
    expect(faceIdx).toBeLessThan(n);

    const i0 = shape.indices[t * 3];
    const i1 = shape.indices[t * 3 + 1];
    const i2 = shape.indices[t * 3 + 2];
    if (i0 === undefined || i1 === undefined || i2 === undefined) {
      throw new Error(`Missing triangle vertex index at ${t}`);
    }

    const v0 = readVertex(shape.positions, i0);
    const v1 = readVertex(shape.positions, i1);
    const v2 = readVertex(shape.positions, i2);

    const verts = faceVertices[faceIdx];
    const welded = faceWeldedVerts[faceIdx];
    if (verts === undefined || welded === undefined) {
      throw new Error(`Face bucket out of bounds: ${faceIdx}`);
    }
    verts.push(v0, v1, v2);

    const w0 = weldIdByRawVertex.get(i0);
    const w1 = weldIdByRawVertex.get(i1);
    const w2 = weldIdByRawVertex.get(i2);
    if (w0 !== undefined) welded.add(w0);
    if (w1 !== undefined) welded.add(w1);
    if (w2 !== undefined) welded.add(w2);

    faceAreas[faceIdx] = (faceAreas[faceIdx] ?? 0) + triangleArea(v0, v1, v2);
  }

  return {
    faceVertices,
    faceWeldedVerts,
    faceAreas,
    nonFaceTriangleCount,
  };
}

function verifyPlanarityAndConvexity(
  shape: DieShape,
  faceVertices: Vec3[][],
  negateForD4: boolean,
): void {
  const n = shape.faces;
  const allVertexCount = shape.positions.length / 3;
  const allVertices: Vec3[] = [];
  for (let vi = 0; vi < allVertexCount; vi += 1) {
    allVertices.push(readVertex(shape.positions, vi));
  }

  const sign = negateForD4 && n === 4 ? -1 : 1;

  for (let f = 0; f < n; f += 1) {
    const rawNormal = getFaceNormal(shape, f);
    const vertsOnFace = faceVertices[f];
    if (rawNormal === undefined || vertsOnFace === undefined) {
      throw new Error(`Missing face data for face ${f}`);
    }
    expect(vertsOnFace.length).toBeGreaterThanOrEqual(3);

    const nLen = Math.hypot(rawNormal[0], rawNormal[1], rawNormal[2]);
    expect(nLen).toBeGreaterThan(0.99);
    const nf: Vec3 = [
      (sign * rawNormal[0]) / nLen,
      (sign * rawNormal[1]) / nLen,
      (sign * rawNormal[2]) / nLen,
    ];

    let dSum = 0;
    for (const v of vertsOnFace) {
      dSum += dot3(nf, v);
    }
    const df = dSum / vertsOnFace.length;

    for (const v of vertsOnFace) {
      expect(Math.abs(dot3(nf, v) - df)).toBeLessThan(2e-3);
    }
    for (const v of allVertices) {
      expect(dot3(nf, v)).toBeLessThanOrEqual(df + 3e-3);
    }
  }
}

function verifyFullNFaceShape(n: number, startQuat: Quat, targetFace: number): void {
  const shape = generateDieShape(n);

  expect(shape.faces).toBe(n);
  expect(shape.faceValues.length).toBe(n);
  const valueSet = new Set<number>(shape.faceValues);
  expect(valueSet.size).toBe(n);
  for (let v = 1; v <= n; v += 1) {
    expect(valueSet.has(v)).toBe(true);
  }

  const meshInfo = verifyClosedWeldedMesh(shape);
  const { faceVertices, faceWeldedVerts, faceAreas, nonFaceTriangleCount } =
    collectFaceGeometry(shape, meshInfo.weldIdByRawVertex);

  expect(nonFaceTriangleCount).toBe(0);
  verifyPlanarityAndConvexity(shape, faceVertices, true);

  let minArea = Infinity;
  let maxArea = 0;
  for (let f = 0; f < n; f += 1) {
    const area = faceAreas[f] ?? 0;
    if (area < minArea) minArea = area;
    if (area > maxArea) maxArea = area;
  }
  expect(minArea).toBeGreaterThan(0);
  expect(maxArea / minArea).toBeLessThanOrEqual(1.5);

  if (n >= 6 && n % 2 === 0) {
    for (let i = 0; i < n; i += 1) {
      const opp = n - 1 - i;
      const vi = shape.faceValues[i];
      const vo = shape.faceValues[opp];
      const ni = getFaceNormal(shape, i);
      const no = getFaceNormal(shape, opp);
      if (
        vi === undefined ||
        vo === undefined ||
        ni === undefined ||
        no === undefined
      ) {
        throw new Error(`Missing opposite face data at ${i} for n=${n}`);
      }
      expect(vi + vo).toBe(n + 1);
      expect(dot3(ni, no)).toBeLessThan(-0.99);
    }
  }

  if (n >= 9 && n % 2 === 1) {
    for (let a = 0; a < n; a += 1) {
      const setA = faceWeldedVerts[a];
      const valA = shape.faceValues[a];
      if (setA === undefined || valA === undefined) {
        throw new Error(`Missing odd-N face data at ${a} for n=${n}`);
      }
      for (let b = a + 1; b < n; b += 1) {
        const setB = faceWeldedVerts[b];
        const valB = shape.faceValues[b];
        if (setB === undefined || valB === undefined) {
          throw new Error(`Missing odd-N face data at ${b} for n=${n}`);
        }
        let shared = 0;
        for (const wv of setA) {
          if (setB.has(wv)) {
            shared += 1;
            if (shared >= 2) break;
          }
        }
        if (shared >= 2) {
          expect(Math.abs(valA - valB)).not.toBe(1);
        }
      }
    }
  }

  const shape2 = generateDieShape(n);
  expect(Array.from(shape2.positions)).toEqual(Array.from(shape.positions));
  expect(shape2.faceNormals).toEqual(shape.faceNormals);
  expect(Array.from(shape2.faceValues)).toEqual(Array.from(shape.faceValues));
  expect(Array.from(shape2.indices)).toEqual(Array.from(shape.indices));

  const snapped = computeFaceUpQuatForShape(shape, startQuat, targetFace);
  expect(readTopFaceForShape(shape, snapped)).toBe(targetFace);
}

describe('N-face dice geometry, rolls, schema and physics properties', () => {
  const engine = new DicePhysicsEngine('main');

  beforeAll(async () => {
    await engine.init();
  });

  it('every N from 4 to GEOMETRY_FACE_CUTOFF has N planar faces, closed convex mesh, unique values 1..N, opposite pairs for even N, bounded area spread, determinism and accurate face snap', async () => {
    await check(
      'dice-nface-prop-1',
      fc.property(
        quatArb,
        fc.integer({ min: 0, max: 1_000_000 }),
        (startQuat, faceSeed) => {
          for (let n = 4; n <= GEOMETRY_FACE_CUTOFF; n += 1) {
            const targetFace = ((faceSeed + n) % n) + 1;
            verifyFullNFaceShape(n, startQuat, targetFace);
          }
        },
      ),
      { numRuns: 1 },
    );

    await check(

      'dice-nface-prop-2',
      fc.property(
        fc.integer({ min: 4, max: GEOMETRY_FACE_CUTOFF }),
        quatArb,
        fc.integer({ min: 0, max: 1_000_000 }),
        (n, startQuat, faceSeed) => {
          const shape = getDieShape(n);
          const targetFace = (faceSeed % n) + 1;
          expect(shape.faces).toBe(n);
          expect(shape.faceValues.length).toBe(n);
          const snapped = computeFaceUpQuatForShape(shape, startQuat, targetFace);
          expect(readTopFaceForShape(shape, snapped)).toBe(targetFace);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('N = 2 coin has closed convex mesh, 2 opposite planar faces, cylinder collider and accurate face snap', async () => {
    await check(
      'dice-nface-prop-3',
      fc.property(quatArb, fc.constantFrom(1, 2), (startQuat, targetFace) => {
        const shape = getDieShape(2);
        const meshInfo = verifyClosedWeldedMesh(shape);
        const { faceVertices, nonFaceTriangleCount } = collectFaceGeometry(
          shape,
          meshInfo.weldIdByRawVertex,
        );

        expect(shape.faces).toBe(2);
        expect(Array.from(shape.faceValues)).toEqual([1, 2]);
        expect(shape.faceNormals.length).toBe(6);

        const n0 = getFaceNormal(shape, 0);
        const n1 = getFaceNormal(shape, 1);
        if (n0 === undefined || n1 === undefined) {
          throw new Error('Coin must have 2 face normals');
        }
        expect(Math.abs(n0[0])).toBeLessThan(1e-5);
        expect(Math.abs(n0[2])).toBeLessThan(1e-5);
        expect(Math.abs(n1[0])).toBeLessThan(1e-5);
        expect(Math.abs(n1[2])).toBeLessThan(1e-5);
        expect(Math.abs(Math.abs(n0[1]) - 1)).toBeLessThan(1e-5);
        expect(Math.abs(n0[1] + n1[1])).toBeLessThan(1e-5);
        expect(dot3(n0, n1)).toBeLessThan(-0.999);

        verifyPlanarityAndConvexity(shape, faceVertices, false);
        expect(nonFaceTriangleCount).toBeGreaterThan(0);
        expect(facesToFaceBucket(2)).toBe(2);
        expect(selectDieColliderSpec(2).kind).toBe('cylinder');

        const snapped = computeFaceUpQuatForShape(shape, startQuat, targetFace);
        expect(readTopFaceForShape(shape, snapped)).toBe(targetFace);
      }),
      { numRuns: 30 },
    );
  });

  it('N = 3 triangular prism has closed convex mesh, 3 planar side faces, capped ends and accurate face snap', async () => {
    await check(
      'dice-nface-prop-4',
      fc.property(quatArb, fc.constantFrom(1, 2, 3), (startQuat, targetFace) => {
        const shape = getDieShape(3);
        const meshInfo = verifyClosedWeldedMesh(shape);
        const { faceVertices, nonFaceTriangleCount } = collectFaceGeometry(
          shape,
          meshInfo.weldIdByRawVertex,
        );

        expect(shape.faces).toBe(3);
        expect(shape.faceValues.length).toBe(3);
        expect(new Set<number>(shape.faceValues)).toEqual(new Set<number>([1, 2, 3]));

        verifyPlanarityAndConvexity(shape, faceVertices, false);
        expect(nonFaceTriangleCount).toBeGreaterThanOrEqual(2);
        expect(facesToFaceBucket(3)).toBe(3);

        const snapped = computeFaceUpQuatForShape(shape, startQuat, targetFace);
        expect(readTopFaceForShape(shape, snapped)).toBe(targetFace);
      }),
      { numRuns: 30 },
    );
  });

  it('pre-baked shapes validate against schema and lazy N populate the LRU cache', async () => {
    await check(
      'dice-nface-prop-5',
      fc.property(fc.constantFrom(21, 23, 29, 37, 53, 73, 99), (lazyN) => {
        const parsed = BakedDiceShapesSchema.parse(bakedShapesJson);
        expect(parsed).toBeDefined();

        clearShapeLruCache();
        const statsBefore = getShapeLruStats();
        expect(statsBefore.prebakedCount).toBeGreaterThanOrEqual(24);
        expect(statsBefore.size).toBe(0);

        const first = getDieShape(lazyN);
        expect(first.faces).toBe(lazyN);

        const statsAfterFirst = getShapeLruStats();
        expect(statsAfterFirst.size).toBe(1);
        expect(statsAfterFirst.prebakedCount).toBe(statsBefore.prebakedCount);

        const second = getDieShape(lazyN);
        expect(second).toBe(first);

        const statsAfterSecond = getShapeLruStats();
        expect(statsAfterSecond.size).toBe(1);
      }),
      { numRuns: 14 },
    );
  });

  it('BigNum N (1e6, 1e100, 1e100000) rolls stay in [1, N], are deterministic per seed and roughly uniform', async () => {
    await check(
      'dice-nface-prop-6',
      fc.property(
        fc.constantFrom<BigNum>(
          normalizeBigNum(1, 6),
          normalizeBigNum(1, 100),
          normalizeBigNum(1, 100000),
        ),
        fc.integer({ min: 1, max: 1_000_000 }),
        quatArb,
        (bigN, seed, startQuat) => {
          const rng1 = new SeededRng(seed);
          const rng2 = new SeededRng(seed);
          const rollCount = 600;
          const deciles: number[] = Array.from({ length: 10 }, () => 0);

          for (let i = 0; i < rollCount; i += 1) {
            const r = rollUniform(rng1, bigN);
            const r2 = rollUniform(rng2, bigN);

            expect(compareBigNum(r, BIG_ONE)).toBeGreaterThanOrEqual(0);
            expect(compareBigNum(r, bigN)).toBeLessThanOrEqual(0);
            expect(compareBigNum(r, r2)).toBe(0);
            expect(formatBigNum(r).length).toBeGreaterThan(0);

            const decile = Math.min(
              9,
              Math.floor(toNumber(divBigNum(r, bigN)) * 10),
            );
            deciles[decile] = (deciles[decile] ?? 0) + 1;
          }

          const expected = rollCount / 10;
          let chiSquared = 0;
          for (let d = 0; d < 10; d += 1) {
            const hits = deciles[d] ?? 0;
            expect(hits).toBeGreaterThan(0);
            const diff = hits - expected;
            chiSquared += (diff * diff) / expected;
          }
          expect(chiSquared).toBeLessThan(45);

          expect(facesToFaceBucket(bigN)).toBe(SPHERE_FACE_BUCKET);
          expect(selectDieColliderSpec(bigN).kind).toBe('ball');

          const sphereQuat = computeSphereUpQuat(startQuat);
          const rotatedUp = rotateVecByQuat([0, 1, 0], sphereQuat);
          expect(dot3(rotatedUp, [0, 1, 0])).toBeGreaterThan(0.999);
        },
      ),
      { numRuns: 6 },
    );
  });

  it('reshape swaps colliders, emits reshape events, and rings/settled buffers hold HERO_DIE_CAP_MAX without dropping', async () => {
    await check(
      'dice-nface-prop-7',
      fc.property(
        fc.integer({ min: 1, max: 100000 }),
        fc.constantFrom(2, 3, 10, 24, 60, 100, 1000000),
        (seed, newFaces) => {
          engine.reset();

          const dieCount = 20;
          const spawnSpecs = DicePhysicsEngine.makeSeededNFaceSpecs(dieCount, 6, seed);
          engine.spawnDice(spawnSpecs, seed);

          for (let s = 0; s < 5; s += 1) {
            engine.step(1 / 60);
          }

          const ids = engine.getActiveDieIds(dieCount);
          const reshapeSpecs = ids.map((id) => ({
            id,
            newFaces,
          }));
          const result = engine.reshapeDice(reshapeSpecs);
          const frame = engine.step(1 / 60);

          const expectedBucket = facesToFaceBucket(newFaces);

          expect(result.reshaped).toBe(dieCount);
          expect(frame.eventRings.capacity).toBeGreaterThanOrEqual(HERO_DIE_CAP_MAX);
          expect(frame.eventRings.reshapeCount).toBe(dieCount);

          for (let i = 0; i < frame.eventRings.reshapeCount; i += 1) {
            expect(frame.eventRings.reshapeToBucket[i]).toBe(expectedBucket);
          }

          expect(frame.count).toBe(dieCount);
          for (let i = 0; i < frame.count; i += 1) {
            expect(frame.faceBucket[i]).toBe(expectedBucket);
          }

          expect(selectDieColliderSpec(COLLIDER_BALL_CUTOFF).kind).toBe('ball');
        },
      ),
      { numRuns: 4 },
    );
  });

  it('content schema validates numeric and BigNum faces and applies default 6', async () => {
    await check(
      'dice-nface-prop-8',
      fc.property(
        fc.integer({ min: 2, max: 10000 }),
        fc.double({ min: 1, max: 9.999999, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: 1, max: 100000 }),
        (numFaces, mantissa, exp10) => {
          expect(DieFacesSchema.parse(numFaces)).toBe(numFaces);

          const bigFaces = floorBigNum(normalizeBigNum(mantissa, exp10));
          const parsedBig = DieFacesSchema.parse(bigFaces);
          expect(parsedBig).toEqual(bigFaces);

          const fromNumBig = fromNumber(numFaces);
          expect(DieFacesSchema.parse(fromNumBig)).toEqual(fromNumBig);
        },
      ),
      { numRuns: 50 },
    );

    await check(

      'dice-nface-prop-9',
      fc.property(
        fc.constantFrom<unknown>(
          0,
          -1,
          -5,
          2.5,
          { mantissa: 1.5, exp10: 0 },
          { mantissa: 5, exp10: -1 },
        ),
        (invalidFaces) => {
          expect(DieFacesSchema.safeParse(invalidFaces).success).toBe(false);
        },
      ),
      { numRuns: 20 },
    );

    await check(

      'dice-nface-prop-10',
      fc.property(
        fc.stringMatching(/^[a-z][a-z0-9_]{1,15}$/),
        fc.stringMatching(/^[A-Za-z][A-Za-z0-9 ]{0,20}$/),
        (id, name) => {
          expect(DEFAULT_DIE_FACES).toBe(6);
          const parsed = DieContentSchema.parse({
            schemaVersion: 1,
            id,
            kind: 'item',
            name,
          });
          expect(parsed.faces).toEqual({ mantissa: DEFAULT_DIE_FACES, exp10: 0 });
        },
      ),
      { numRuns: 25 },
    );
  });
});
