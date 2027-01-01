import { GEOMETRY_FACE_CUTOFF, type DieShapeGeometry } from './handoff.ts';
import type { BakedDieShape } from './bakedShapesSchema.ts';

export const NON_FACE_INDEX = 0xffff;
export const DEFAULT_SHAPE_RADIUS = 0.52;
export const DEFAULT_RELAX_ITERATIONS = 64;
export const DEFAULT_LRU_CAPACITY = 64;

export type Vec3 = readonly [number, number, number];
export type Quat = readonly [number, number, number, number];

type MutableVec3 = [number, number, number];

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const HALF_SPACE_EXTENT = 10;
const CLIP_EPS = 1e-9;
const VERTEX_DEDUP_EPS_SQ = 1e-12;
const WELD_TOLERANCE = 1e-4;
const WORLD_UP: Vec3 = [0, 1, 0];

const prebakedShapes = new Map<number, DieShapeGeometry>();
const shapeLruCache = new Map<number, DieShapeGeometry>();

// ---------------------------------------------------------------------------
// Pure vector & quaternion math helpers
// ---------------------------------------------------------------------------

function vec3Length(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

function vec3DistSq(a: Vec3, b: Vec3): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz;
}

function vec3Dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function vec3Cross(a: Vec3, b: Vec3): MutableVec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function vec3Normalize(v: Vec3, fallback: Vec3 = WORLD_UP): MutableVec3 {
  const len = vec3Length(v);
  if (len <= 1e-12) {
    return [fallback[0], fallback[1], fallback[2]];
  }
  const inv = 1 / len;
  return [v[0] * inv, v[1] * inv, v[2] * inv];
}

function vec3Negate(v: Vec3): MutableVec3 {
  return [-v[0], -v[1], -v[2]];
}

function vec3Lerp(a: Vec3, b: Vec3, t: number): MutableVec3 {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function quatNormalize(q: Quat): [number, number, number, number] {
  const len = Math.hypot(q[0], q[1], q[2], q[3]);
  if (len <= 1e-12) {
    return [0, 0, 0, 1];
  }
  const inv = 1 / len;
  return [q[0] * inv, q[1] * inv, q[2] * inv, q[3] * inv];
}

function quatMultiply(a: Quat, b: Quat): [number, number, number, number] {
  const ax = a[0];
  const ay = a[1];
  const az = a[2];
  const aw = a[3];
  const bx = b[0];
  const by = b[1];
  const bz = b[2];
  const bw = b[3];
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

function rotateVec3ByQuat(v: Vec3, q: Quat): MutableVec3 {
  const qx = q[0];
  const qy = q[1];
  const qz = q[2];
  const qw = q[3];
  const vx = v[0];
  const vy = v[1];
  const vz = v[2];

  // v' = v + qw * t + cross(q.xyz, t), where t = 2 * cross(q.xyz, v)
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);

  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

function quatFromUnitVectors(from: Vec3, to: Vec3): [number, number, number, number] {
  const d = vec3Dot(from, to);
  if (d > 0.999999) {
    return [0, 0, 0, 1];
  }
  if (d < -0.999999) {
    // 180-degree rotation around any axis orthogonal to `from`.
    let axis = vec3Cross([1, 0, 0], from);
    if (vec3Dot(axis, axis) < 1e-6) {
      axis = vec3Cross([0, 0, 1], from);
    }
    const unitAxis = vec3Normalize(axis);
    return [unitAxis[0], unitAxis[1], unitAxis[2], 0];
  }
  const c = vec3Cross(from, to);
  return quatNormalize([c[0], c[1], c[2], 1 + d]);
}

function roundTo4(value: number): number {
  const rounded = Math.round(value * 10000) / 10000;
  return rounded === 0 ? 0 : rounded;
}

function computePolygonNormal(points: readonly Vec3[]): MutableVec3 {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  const count = points.length;
  for (let i = 0; i < count; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % count]!;
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return vec3Normalize([nx, ny, nz]);
}

function computePolygonCenter(points: readonly Vec3[]): MutableVec3 {
  const count = points.length;
  if (count === 0) {
    return [0, 0, 0];
  }
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 0; i < count; i++) {
    const p = points[i]!;
    sx += p[0];
    sy += p[1];
    sz += p[2];
  }
  const inv = 1 / count;
  return [sx * inv, sy * inv, sz * inv];
}

// ---------------------------------------------------------------------------
// Mesh assembly helper
// ---------------------------------------------------------------------------

interface MeshBuilder {
  positions: number[];
  normals: number[];
  faceIndex: number[];
  indices: number[];
}

function createMeshBuilder(): MeshBuilder {
  return {
    positions: [],
    normals: [],
    faceIndex: [],
    indices: [],
  };
}

function pushPolygon(
  builder: MeshBuilder,
  vertices: readonly Vec3[],
  normal: Vec3,
  fIdx: number,
): void {
  const count = vertices.length;
  if (count < 3) {
    return;
  }
  const base = builder.positions.length / 3;
  for (let i = 0; i < count; i++) {
    const v = vertices[i]!;
    builder.positions.push(v[0], v[1], v[2]);
    builder.normals.push(normal[0], normal[1], normal[2]);
    builder.faceIndex.push(fIdx);
  }
  for (let k = 1; k < count - 1; k++) {
    builder.indices.push(base, base + k, base + k + 1);
  }
}

// ---------------------------------------------------------------------------
// Spatial welding helper
// ---------------------------------------------------------------------------

interface WeldedVertices {
  readonly coords: MutableVec3[];
  readonly remap: Int32Array;
}

function weldPositions(positions: Float32Array, tolerance: number): WeldedVertices {
  const vertexCount = Math.floor(positions.length / 3);
  const remap = new Int32Array(vertexCount);
  const coords: MutableVec3[] = [];
  const grid = new Map<string, number[]>();
  const invCell = 1 / tolerance;
  const tolSq = tolerance * tolerance;

  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3]!;
    const y = positions[i * 3 + 1]!;
    const z = positions[i * 3 + 2]!;
    const cx = Math.floor(x * invCell);
    const cy = Math.floor(y * invCell);
    const cz = Math.floor(z * invCell);

    let matched = -1;
    for (let dx = -1; dx <= 1 && matched === -1; dx++) {
      for (let dy = -1; dy <= 1 && matched === -1; dy++) {
        for (let dz = -1; dz <= 1 && matched === -1; dz++) {
          const bucket = grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (bucket === undefined) {
            continue;
          }
          for (let b = 0; b < bucket.length; b++) {
            const candidateIdx = bucket[b]!;
            const c = coords[candidateIdx]!;
            const ddx = x - c[0];
            const ddy = y - c[1];
            const ddz = z - c[2];
            if (ddx * ddx + ddy * ddy + ddz * ddz <= tolSq) {
              matched = candidateIdx;
              break;
            }
          }
        }
      }
    }

    if (matched !== -1) {
      remap[i] = matched;
    } else {
      const newIdx = coords.length;
      coords.push([x, y, z]);
      remap[i] = newIdx;
      const key = `${cx},${cy},${cz}`;
      const bucket = grid.get(key);
      if (bucket !== undefined) {
        bucket.push(newIdx);
      } else {
        grid.set(key, [newIdx]);
      }
    }
  }

  return { coords, remap };
}

// ---------------------------------------------------------------------------
// Half-space intersection & relaxation for N >= 4
// ---------------------------------------------------------------------------

function buildOrthonormalBasis(normal: Vec3): [MutableVec3, MutableVec3] {
  const ref: Vec3 = Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = vec3Normalize(vec3Cross(ref, normal));
  const v = vec3Normalize(vec3Cross(normal, u));
  return [u, v];
}

function clipPolygonAgainstHalfSpace(
  polygon: readonly MutableVec3[],
  normal: Vec3,
): MutableVec3[] {
  const count = polygon.length;
  if (count < 3) {
    return [];
  }
  const output: MutableVec3[] = [];
  for (let i = 0; i < count; i++) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % count]!;
    const da = vec3Dot(normal, a) - 1;
    const db = vec3Dot(normal, b) - 1;
    const aInside = da <= CLIP_EPS;
    const bInside = db <= CLIP_EPS;

    if (aInside && bInside) {
      output.push(b);
    } else if (aInside && !bInside) {
      const denom = da - db;
      const t = Math.abs(denom) > 1e-15 ? Math.min(1, Math.max(0, da / denom)) : 0;
      output.push(vec3Lerp(a, b, t));
    } else if (!aInside && bInside) {
      const denom = da - db;
      const t = Math.abs(denom) > 1e-15 ? Math.min(1, Math.max(0, da / denom)) : 0;
      output.push(vec3Lerp(a, b, t));
      output.push(b);
    }
  }
  return output;
}

function deduplicatePolygon(polygon: readonly MutableVec3[]): MutableVec3[] {
  const cleaned: MutableVec3[] = [];
  for (let i = 0; i < polygon.length; i++) {
    const curr = polygon[i]!;
    if (cleaned.length === 0 || vec3DistSq(cleaned[cleaned.length - 1]!, curr) >= VERTEX_DEDUP_EPS_SQ) {
      cleaned.push(curr);
    }
  }
  while (cleaned.length > 1 && vec3DistSq(cleaned[0]!, cleaned[cleaned.length - 1]!) < VERTEX_DEDUP_EPS_SQ) {
    cleaned.pop();
  }
  return cleaned;
}

function intersectHalfSpaces(normals: readonly Vec3[]): MutableVec3[][] {
  const n = normals.length;
  const polygons: MutableVec3[][] = new Array(n);

  for (let i = 0; i < n; i++) {
    const ni = normals[i]!;
    const [u, v] = buildOrthonormalBasis(ni);
    const s = HALF_SPACE_EXTENT;

    // Initial large CCW square on the plane ni . x = 1.
    let poly: MutableVec3[] = [
      [ni[0] - s * u[0] - s * v[0], ni[1] - s * u[1] - s * v[1], ni[2] - s * u[2] - s * v[2]],
      [ni[0] + s * u[0] - s * v[0], ni[1] + s * u[1] - s * v[1], ni[2] + s * u[2] - s * v[2]],
      [ni[0] + s * u[0] + s * v[0], ni[1] + s * u[1] + s * v[1], ni[2] + s * u[2] + s * v[2]],
      [ni[0] - s * u[0] + s * v[0], ni[1] - s * u[1] + s * v[1], ni[2] - s * u[2] + s * v[2]],
    ];

    for (let j = 0; j < n; j++) {
      if (j === i) {
        continue;
      }
      poly = clipPolygonAgainstHalfSpace(poly, normals[j]!);
      if (poly.length < 3) {
        break;
      }
    }

    polygons[i] = deduplicatePolygon(poly);
  }

  let maxRadius = 0;
  for (let i = 0; i < n; i++) {
    const poly = polygons[i]!;
    for (let k = 0; k < poly.length; k++) {
      const r = vec3Length(poly[k]!);
      if (r > maxRadius) {
        maxRadius = r;
      }
    }
  }

  const scale = maxRadius > 1e-12 ? DEFAULT_SHAPE_RADIUS / maxRadius : 1;
  for (let i = 0; i < n; i++) {
    const poly = polygons[i]!;
    for (let k = 0; k < poly.length; k++) {
      const p = poly[k]!;
      p[0] *= scale;
      p[1] *= scale;
      p[2] *= scale;
    }
  }

  return polygons;
}

function buildGeometryFromPolygons(
  outwardNormals: readonly Vec3[],
  polygons: readonly (readonly Vec3[])[],
  faceValuesArr: readonly number[],
  snapNormals?: readonly Vec3[],
): DieShapeGeometry {
  const faces = outwardNormals.length;
  const builder = createMeshBuilder();
  const faceCenters = new Float32Array(faces * 3);
  const faceNormals = new Float32Array(faces * 3);
  const faceValues = new Uint16Array(faces);

  for (let i = 0; i < faces; i++) {
    const poly = polygons[i]!;
    const outNormal = outwardNormals[i]!;
    const storedNormal = snapNormals !== undefined ? snapNormals[i]! : outNormal;
    const center = computePolygonCenter(poly);

    faceCenters[i * 3] = center[0];
    faceCenters[i * 3 + 1] = center[1];
    faceCenters[i * 3 + 2] = center[2];

    faceNormals[i * 3] = storedNormal[0];
    faceNormals[i * 3 + 1] = storedNormal[1];
    faceNormals[i * 3 + 2] = storedNormal[2];

    faceValues[i] = faceValuesArr[i]!;
    pushPolygon(builder, poly, outNormal, i);
  }

  return {
    faces,
    positions: new Float32Array(builder.positions),
    normals: new Float32Array(builder.normals),
    faceIndex: new Uint16Array(builder.faceIndex),
    faceCenters,
    faceNormals,
    faceValues,
    indices: new Uint32Array(builder.indices),
  };
}

// ---------------------------------------------------------------------------
// Special shapes: N = 2 (coin) and N = 3 (capped triangular prism)
// ---------------------------------------------------------------------------

function generateCoinShape(): DieShapeGeometry {
  const segments = 24;
  const radius = 0.48;
  const halfHeight = 0.11;

  const topRing: MutableVec3[] = [];
  const botRing: MutableVec3[] = [];
  for (let k = 0; k < segments; k++) {
    const theta = (2 * Math.PI * k) / segments;
    const x = radius * Math.cos(theta);
    const z = -radius * Math.sin(theta);
    topRing.push([x, halfHeight, z]);
    botRing.push([x, -halfHeight, z]);
  }

  const botLoop: MutableVec3[] = [];
  for (let k = segments - 1; k >= 0; k--) {
    botLoop.push(botRing[k]!);
  }

  const builder = createMeshBuilder();
  pushPolygon(builder, topRing, [0, 1, 0], 0);
  pushPolygon(builder, botLoop, [0, -1, 0], 1);

  for (let k = 0; k < segments; k++) {
    const next = (k + 1) % segments;
    const b0 = botRing[k]!;
    const b1 = botRing[next]!;
    const t1 = topRing[next]!;
    const t0 = topRing[k]!;
    const quad: readonly Vec3[] = [b0, b1, t1, t0];
    const normal = computePolygonNormal(quad);
    pushPolygon(builder, quad, normal, NON_FACE_INDEX);
  }

  return {
    faces: 2,
    positions: new Float32Array(builder.positions),
    normals: new Float32Array(builder.normals),
    faceIndex: new Uint16Array(builder.faceIndex),
    faceCenters: new Float32Array([0, halfHeight, 0, 0, -halfHeight, 0]),
    faceNormals: new Float32Array([0, 1, 0, 0, -1, 0]),
    faceValues: new Uint16Array([1, 2]),
    indices: new Uint32Array(builder.indices),
  };
}

function generateTriangularPrismShape(): DieShapeGeometry {
  const halfLen = 0.42;
  const prismRadius = 0.34;
  const endApexZ = 0.50;

  // Ridge corners sit halfway between the 3 face normal angles (0, 2*PI/3, 4*PI/3).
  const ridgeAngles: readonly [number, number, number] = [
    -Math.PI / 3,
    Math.PI / 3,
    Math.PI,
  ];

  const frontRing: MutableVec3[] = [];
  const backRing: MutableVec3[] = [];
  for (let i = 0; i < 3; i++) {
    const angle = ridgeAngles[i]!;
    const x = prismRadius * Math.cos(angle);
    const y = prismRadius * Math.sin(angle);
    frontRing.push([x, y, halfLen]);
    backRing.push([x, y, -halfLen]);
  }

  const frontApex: Vec3 = [0, 0, endApexZ];
  const backApex: Vec3 = [0, 0, -endApexZ];

  const builder = createMeshBuilder();
  const faceCenters = new Float32Array(9);
  const faceNormals = new Float32Array(9);
  const faceValues = new Uint16Array([1, 2, 3]);

  for (let k = 0; k < 3; k++) {
    const next = (k + 1) % 3;
    const faceAngle = (2 * Math.PI * k) / 3;
    const normal: Vec3 = [Math.cos(faceAngle), Math.sin(faceAngle), 0];
    const quad: readonly Vec3[] = [
      frontRing[k]!,
      backRing[k]!,
      backRing[next]!,
      frontRing[next]!,
    ];
    const center = computePolygonCenter(quad);

    faceCenters[k * 3] = center[0];
    faceCenters[k * 3 + 1] = center[1];
    faceCenters[k * 3 + 2] = center[2];

    faceNormals[k * 3] = normal[0];
    faceNormals[k * 3 + 1] = normal[1];
    faceNormals[k * 3 + 2] = normal[2];

    pushPolygon(builder, quad, normal, k);
  }

  // Pyramid end caps at +Z and -Z.
  for (let i = 0; i < 3; i++) {
    const j = (i + 1) % 3;
    const frontTri: readonly Vec3[] = [frontRing[i]!, frontRing[j]!, frontApex];
    pushPolygon(builder, frontTri, computePolygonNormal(frontTri), NON_FACE_INDEX);

    const backTri: readonly Vec3[] = [backRing[j]!, backRing[i]!, backApex];
    pushPolygon(builder, backTri, computePolygonNormal(backTri), NON_FACE_INDEX);
  }

  return {
    faces: 3,
    positions: new Float32Array(builder.positions),
    normals: new Float32Array(builder.normals),
    faceIndex: new Uint16Array(builder.faceIndex),
    faceCenters,
    faceNormals,
    faceValues,
    indices: new Uint32Array(builder.indices),
  };
}

// ---------------------------------------------------------------------------
// Canonical standard solids (N = 4, 6, 8, 10, 12, 20)
// ---------------------------------------------------------------------------

function pairWithAntipodes(upper: readonly Vec3[]): MutableVec3[] {
  const k = upper.length;
  const n = k * 2;
  const normals: MutableVec3[] = new Array(n);
  for (let i = 0; i < k; i++) {
    const u = upper[i]!;
    normals[i] = [u[0], u[1], u[2]];
    normals[n - 1 - i] = [-u[0], -u[1], -u[2]];
  }
  return normals;
}

function sequentialValues(n: number): number[] {
  const values: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    values[i] = i + 1;
  }
  return values;
}

function generateTetrahedronShape(): DieShapeGeometry {
  const apexDirs: readonly MutableVec3[] = [
    vec3Normalize([1, 1, 1]),
    vec3Normalize([1, -1, -1]),
    vec3Normalize([-1, 1, -1]),
    vec3Normalize([-1, -1, 1]),
  ];
  const outwardNormals = apexDirs.map((a) => vec3Negate(a));
  const polygons = intersectHalfSpaces(outwardNormals);
  return buildGeometryFromPolygons(outwardNormals, polygons, [1, 2, 3, 4], apexDirs);
}

function generateCubeShape(): DieShapeGeometry {
  const normals = pairWithAntipodes([
    [0, 1, 0],
    [1, 0, 0],
    [0, 0, 1],
  ]);
  const polygons = intersectHalfSpaces(normals);
  return buildGeometryFromPolygons(normals, polygons, sequentialValues(6));
}

function generateOctahedronShape(): DieShapeGeometry {
  const normals = pairWithAntipodes([
    vec3Normalize([1, 1, 1]),
    vec3Normalize([-1, 1, 1]),
    vec3Normalize([-1, 1, -1]),
    vec3Normalize([1, 1, -1]),
  ]);
  const polygons = intersectHalfSpaces(normals);
  return buildGeometryFromPolygons(normals, polygons, sequentialValues(8));
}

function generateTrapezohedron10Shape(): DieShapeGeometry {
  const sinAlpha = 0.42;
  const cosAlpha = Math.sqrt(1 - sinAlpha * sinAlpha);
  const upper: MutableVec3[] = [];
  for (let k = 0; k < 5; k++) {
    const theta = (2 * Math.PI * k) / 5;
    upper.push([cosAlpha * Math.cos(theta), sinAlpha, cosAlpha * Math.sin(theta)]);
  }
  const normals = pairWithAntipodes(upper);
  const polygons = intersectHalfSpaces(normals);
  return buildGeometryFromPolygons(normals, polygons, sequentialValues(10));
}

function generateDodecahedronShape(): DieShapeGeometry {
  const phi = (1 + Math.sqrt(5)) / 2;
  const normals = pairWithAntipodes([
    vec3Normalize([0, 1, phi]),
    vec3Normalize([0, 1, -phi]),
    vec3Normalize([1, phi, 0]),
    vec3Normalize([-1, phi, 0]),
    vec3Normalize([phi, 0, 1]),
    vec3Normalize([phi, 0, -1]),
  ]);
  const polygons = intersectHalfSpaces(normals);
  return buildGeometryFromPolygons(normals, polygons, sequentialValues(12));
}

function generateIcosahedronShape(): DieShapeGeometry {
  const phi = (1 + Math.sqrt(5)) / 2;
  const invPhi = 1 / phi;
  const normals = pairWithAntipodes([
    vec3Normalize([1, 1, 1]),
    vec3Normalize([1, 1, -1]),
    vec3Normalize([-1, 1, 1]),
    vec3Normalize([-1, 1, -1]),
    vec3Normalize([0, invPhi, phi]),
    vec3Normalize([0, invPhi, -phi]),
    vec3Normalize([invPhi, phi, 0]),
    vec3Normalize([-invPhi, phi, 0]),
    vec3Normalize([phi, 0, invPhi]),
    vec3Normalize([phi, 0, -invPhi]),
  ]);
  const polygons = intersectHalfSpaces(normals);
  return buildGeometryFromPolygons(normals, polygons, sequentialValues(20));
}

// ---------------------------------------------------------------------------
// Generic even-N and odd-N spherical relaxation & odd-N numbering
// ---------------------------------------------------------------------------

function generateEvenGenericNormals(n: number): MutableVec3[] {
  const k = n / 2;
  const upper: MutableVec3[] = new Array(k);
  for (let i = 0; i < k; i++) {
    const z = (i + 0.5) / k;
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    const theta = i * GOLDEN_ANGLE;
    upper[i] = [r * Math.cos(theta), z, r * Math.sin(theta)];
  }

  const maxStep = 0.25 / Math.sqrt(n);
  const all: MutableVec3[] = new Array(n);
  const nextUpper: MutableVec3[] = new Array(k);

  for (let iter = 0; iter < DEFAULT_RELAX_ITERATIONS; iter++) {
    for (let i = 0; i < k; i++) {
      const p = upper[i]!;
      all[i] = p;
      all[k + i] = [-p[0], -p[1], -p[2]];
    }

    const decay = 1 - 0.75 * (iter / DEFAULT_RELAX_ITERATIONS);
    const gain = (0.5 / n) * decay;

    for (let i = 0; i < k; i++) {
      const pi = upper[i]!;
      let fx = 0;
      let fy = 0;
      let fz = 0;

      for (let j = 0; j < n; j++) {
        if (j === i) {
          continue;
        }
        const pj = all[j]!;
        const dx = pi[0] - pj[0];
        const dy = pi[1] - pj[1];
        const dz = pi[2] - pj[2];
        const distSq = dx * dx + dy * dy + dz * dz;
        const denom = distSq * Math.sqrt(distSq) + 1e-6;
        fx += dx / denom;
        fy += dy / denom;
        fz += dz / denom;
      }

      // Project out radial component to keep motion tangent to the unit sphere.
      const radial = fx * pi[0] + fy * pi[1] + fz * pi[2];
      let sx = (fx - radial * pi[0]) * gain;
      let sy = (fy - radial * pi[1]) * gain;
      let sz = (fz - radial * pi[2]) * gain;

      const stepLen = Math.hypot(sx, sy, sz);
      if (stepLen > maxStep) {
        const clampScale = maxStep / stepLen;
        sx *= clampScale;
        sy *= clampScale;
        sz *= clampScale;
      }

      nextUpper[i] = vec3Normalize([pi[0] + sx, pi[1] + sy, pi[2] + sz], pi);
    }

    for (let i = 0; i < k; i++) {
      upper[i] = nextUpper[i]!;
    }
  }

  return pairWithAntipodes(upper);
}

function generateOddGenericNormals(n: number): MutableVec3[] {
  const points: MutableVec3[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const z = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    const theta = i * GOLDEN_ANGLE;
    points[i] = [r * Math.cos(theta), z, r * Math.sin(theta)];
  }

  const maxStep = 0.25 / Math.sqrt(n);
  const nextPoints: MutableVec3[] = new Array(n);

  for (let iter = 0; iter < DEFAULT_RELAX_ITERATIONS; iter++) {
    const decay = 1 - 0.75 * (iter / DEFAULT_RELAX_ITERATIONS);
    const gain = (0.5 / n) * decay;

    for (let i = 0; i < n; i++) {
      const pi = points[i]!;
      let fx = 0;
      let fy = 0;
      let fz = 0;

      for (let j = 0; j < n; j++) {
        if (j === i) {
          continue;
        }
        const pj = points[j]!;
        const dx = pi[0] - pj[0];
        const dy = pi[1] - pj[1];
        const dz = pi[2] - pj[2];
        const distSq = dx * dx + dy * dy + dz * dz;
        const denom = distSq * Math.sqrt(distSq) + 1e-6;
        fx += dx / denom;
        fy += dy / denom;
        fz += dz / denom;
      }

      const radial = fx * pi[0] + fy * pi[1] + fz * pi[2];
      let sx = (fx - radial * pi[0]) * gain;
      let sy = (fy - radial * pi[1]) * gain;
      let sz = (fz - radial * pi[2]) * gain;

      const stepLen = Math.hypot(sx, sy, sz);
      if (stepLen > maxStep) {
        const clampScale = maxStep / stepLen;
        sx *= clampScale;
        sy *= clampScale;
        sz *= clampScale;
      }

      nextPoints[i] = vec3Normalize([pi[0] + sx, pi[1] + sy, pi[2] + sz], pi);
    }

    for (let i = 0; i < n; i++) {
      points[i] = nextPoints[i]!;
    }
  }

  return points;
}

function buildFaceAdjacencyFromPolygons(polygons: readonly (readonly Vec3[])[]): Set<number>[] {
  const n = polygons.length;
  const adjacency: Set<number>[] = new Array(n);
  for (let i = 0; i < n; i++) {
    adjacency[i] = new Set<number>();
  }

  const vertexToFaces = new Map<string, number[]>();
  for (let f = 0; f < n; f++) {
    const poly = polygons[f]!;
    for (let k = 0; k < poly.length; k++) {
      const p = poly[k]!;
      const key = `${Math.round(p[0] * 1000)},${Math.round(p[1] * 1000)},${Math.round(p[2] * 1000)}`;
      let list = vertexToFaces.get(key);
      if (list === undefined) {
        list = [];
        vertexToFaces.set(key, list);
      }
      if (!list.includes(f)) {
        list.push(f);
      }
    }
  }

  for (const facesAtVertex of vertexToFaces.values()) {
    for (let a = 0; a < facesAtVertex.length; a++) {
      const fa = facesAtVertex[a]!;
      for (let b = a + 1; b < facesAtVertex.length; b++) {
        const fb = facesAtVertex[b]!;
        adjacency[fa]!.add(fb);
        adjacency[fb]!.add(fa);
      }
    }
  }

  return adjacency;
}

function countConsecutiveConflicts(
  values: readonly number[],
  adjacency: readonly Set<number>[],
): number {
  let conflicts = 0;
  const n = values.length;
  for (let a = 0; a < n; a++) {
    const va = values[a]!;
    for (const b of adjacency[a]!) {
      if (b > a && Math.abs(va - values[b]!) === 1) {
        conflicts++;
      }
    }
  }
  return conflicts;
}

function findNonAdjacentHamiltonianPath(
  adjacency: readonly Set<number>[],
): number[] | null {
  const n = adjacency.length;
  const nonNeighbors: number[][] = new Array(n);
  let degreeOneCount = 0;

  for (let i = 0; i < n; i++) {
    const list: number[] = [];
    const adj = adjacency[i]!;
    for (let j = 0; j < n; j++) {
      if (j !== i && !adj.has(j)) {
        list.push(j);
      }
    }
    if (list.length === 0) {
      return null;
    }
    if (list.length === 1) {
      degreeOneCount++;
    }
    nonNeighbors[i] = list;
  }

  // Necessary conditions for a Hamiltonian path in the complement graph.
  if (degreeOneCount > 2) {
    return null;
  }

  // Connectivity check on the complement graph.
  const reachable = new Uint8Array(n);
  const queue: number[] = [0];
  reachable[0] = 1;
  let reached = 1;
  for (let q = 0; q < queue.length; q++) {
    const curr = queue[q]!;
    const nbrs = nonNeighbors[curr]!;
    for (let i = 0; i < nbrs.length; i++) {
      const nxt = nbrs[i]!;
      if (reachable[nxt] === 0) {
        reachable[nxt] = 1;
        reached++;
        queue.push(nxt);
      }
    }
  }
  if (reached < n) {
    return null;
  }

  // Start candidates ordered by smallest non-neighbor degree first (Warnsdorff).
  const startOrder: number[] = [];
  for (let i = 0; i < n; i++) {
    startOrder.push(i);
  }
  startOrder.sort((a, b) => nonNeighbors[a]!.length - nonNeighbors[b]!.length || a - b);

  const visited = new Uint8Array(n);
  const path: number[] = new Array(n);
  const maxSteps = 10000;
  let steps = 0;

  function remainingDegree(node: number): number {
    let count = 0;
    const nbrs = nonNeighbors[node]!;
    for (let i = 0; i < nbrs.length; i++) {
      if (visited[nbrs[i]!] === 0) {
        count++;
      }
    }
    return count;
  }

  function backtrack(depth: number, curr: number): boolean {
    if (depth === n) {
      return true;
    }
    if (steps >= maxSteps) {
      return false;
    }
    steps++;

    const candidates: number[] = [];
    const nbrs = nonNeighbors[curr]!;
    for (let i = 0; i < nbrs.length; i++) {
      const nxt = nbrs[i]!;
      if (visited[nxt] === 0) {
        candidates.push(nxt);
      }
    }
    if (candidates.length === 0) {
      return false;
    }

    candidates.sort((a, b) => remainingDegree(a) - remainingDegree(b) || a - b);

    for (let i = 0; i < candidates.length; i++) {
      const nxt = candidates[i]!;
      visited[nxt] = 1;
      path[depth] = nxt;
      if (backtrack(depth + 1, nxt)) {
        return true;
      }
      visited[nxt] = 0;
    }
    return false;
  }

  for (let s = 0; s < startOrder.length && steps < maxSteps; s++) {
    const start = startOrder[s]!;
    visited.fill(0);
    visited[start] = 1;
    path[0] = start;
    if (backtrack(1, start)) {
      return path;
    }
  }

  return null;
}

function assignSpreadFaceValues(polygons: readonly (readonly Vec3[])[]): number[] {
  const n = polygons.length;
  const adjacency = buildFaceAdjacencyFromPolygons(polygons);

  // First try an exact 0-conflict Hamiltonian path in the non-adjacency graph.
  const exactPath = findNonAdjacentHamiltonianPath(adjacency);
  if (exactPath !== null) {
    const values: number[] = new Array(n);
    for (let k = 0; k < n; k++) {
      values[exactPath[k]!] = k + 1;
    }
    return values;
  }

  // Deterministic stride initialization followed by greedy swap repair.
  let stride = Math.floor(n / 2);
  while (stride > 1) {
    let a = stride;
    let b = n;
    while (b !== 0) {
      const t = a % b;
      a = b;
      b = t;
    }
    if (a === 1) {
      break;
    }
    stride--;
  }

  const values: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    values[i] = ((i * stride) % n) + 1;
  }

  let currentConflicts = countConsecutiveConflicts(values, adjacency);
  const maxPasses = n * 4;
  for (let pass = 0; pass < maxPasses && currentConflicts > 0; pass++) {
    let bestA = -1;
    let bestB = -1;
    let bestConflicts = currentConflicts;

    for (let a = 0; a < n; a++) {
      for (let b = a + 1; b < n; b++) {
        const tmp = values[a]!;
        values[a] = values[b]!;
        values[b] = tmp;

        const c = countConsecutiveConflicts(values, adjacency);
        if (c < bestConflicts) {
          bestConflicts = c;
          bestA = a;
          bestB = b;
        }

        values[b] = values[a]!;
        values[a] = tmp;
      }
    }

    if (bestA === -1) {
      break;
    }
    const tmp = values[bestA]!;
    values[bestA] = values[bestB]!;
    values[bestB] = tmp;
    currentConflicts = bestConflicts;
  }

  return values;
}

// ---------------------------------------------------------------------------
// Baked shape encoding & decoding
// ---------------------------------------------------------------------------

function reconstructBoundaryLoop(
  triangles: readonly (readonly [number, number, number])[],
  weldedCoords: readonly Vec3[],
): number[] {
  const directedEdges = new Map<string, [number, number]>();
  const uniqueVerts = new Set<number>();

  for (let t = 0; t < triangles.length; t++) {
    const tri = triangles[t]!;
    const a = tri[0];
    const b = tri[1];
    const c = tri[2];
    if (a === b || b === c || c === a) {
      continue;
    }
    uniqueVerts.add(a);
    uniqueVerts.add(b);
    uniqueVerts.add(c);

    const edges: readonly [number, number][] = [
      [a, b],
      [b, c],
      [c, a],
    ];
    for (let e = 0; e < 3; e++) {
      const from = edges[e]![0];
      const to = edges[e]![1];
      const revKey = `${to},${from}`;
      if (directedEdges.has(revKey)) {
        directedEdges.delete(revKey);
      } else {
        directedEdges.set(`${from},${to}`, [from, to]);
      }
    }
  }

  if (directedEdges.size >= 3) {
    const nextMap = new Map<number, number>();
    let startVert = -1;
    for (const [from, to] of directedEdges.values()) {
      if (startVert === -1) {
        startVert = from;
      }
      nextMap.set(from, to);
    }

    const loop: number[] = [];
    const seen = new Set<number>();
    let curr: number | undefined = startVert;
    while (curr !== undefined && !seen.has(curr)) {
      seen.add(curr);
      loop.push(curr);
      curr = nextMap.get(curr);
    }
    if (loop.length >= 3) {
      return loop;
    }
  }

  // Fallback: sort unique welded vertices angularly around the triangle normal.
  const verts = Array.from(uniqueVerts);
  if (verts.length < 3) {
    return verts;
  }
  const firstTri = triangles[0]!;
  const triPoints: readonly Vec3[] = [
    weldedCoords[firstTri[0]]!,
    weldedCoords[firstTri[1]]!,
    weldedCoords[firstTri[2]]!,
  ];
  const normal = computePolygonNormal(triPoints);
  const [u, v] = buildOrthonormalBasis(normal);
  const pts = verts.map((idx) => weldedCoords[idx]!);
  const center = computePolygonCenter(pts);

  verts.sort((ia, ib) => {
    const pa = weldedCoords[ia]!;
    const pb = weldedCoords[ib]!;
    const ax = pa[0] - center[0];
    const ay = pa[1] - center[1];
    const az = pa[2] - center[2];
    const bx = pb[0] - center[0];
    const by = pb[1] - center[1];
    const bz = pb[2] - center[2];
    const angA = Math.atan2(ax * v[0] + ay * v[1] + az * v[2], ax * u[0] + ay * u[1] + az * u[2]);
    const angB = Math.atan2(bx * v[0] + by * v[1] + bz * v[2], bx * u[0] + by * u[1] + bz * u[2]);
    return angA - angB;
  });
  return verts;
}

export function encodeBakedShape(shape: DieShapeGeometry): BakedDieShape {
  const { coords, remap } = weldPositions(shape.positions, WELD_TOLERANCE);
  const vertices: number[] = new Array(coords.length * 3);
  for (let i = 0; i < coords.length; i++) {
    const c = coords[i]!;
    vertices[i * 3] = roundTo4(c[0]);
    vertices[i * 3 + 1] = roundTo4(c[1]);
    vertices[i * 3 + 2] = roundTo4(c[2]);
  }

  const faceTriangles: [number, number, number][][] = new Array(shape.faces);
  for (let f = 0; f < shape.faces; f++) {
    faceTriangles[f] = [];
  }
  const extraLoops: number[][] = [];

  const triCount = Math.floor(shape.indices.length / 3);
  const vertexCount = Math.floor(shape.positions.length / 3);
  const faceIndexPerTriangle = shape.faceIndex.length === triCount && triCount !== vertexCount;

  for (let t = 0; t < triCount; t++) {
    const i0 = shape.indices[t * 3]!;
    const i1 = shape.indices[t * 3 + 1]!;
    const i2 = shape.indices[t * 3 + 2]!;
    const fIdx = faceIndexPerTriangle ? shape.faceIndex[t]! : shape.faceIndex[i0]!;

    const w0 = remap[i0]!;
    const w1 = remap[i1]!;
    const w2 = remap[i2]!;

    if (fIdx === NON_FACE_INDEX) {
      if (w0 !== w1 && w1 !== w2 && w2 !== w0) {
        extraLoops.push([w0, w1, w2]);
      }
    } else if (fIdx < shape.faces) {
      faceTriangles[fIdx]!.push([w0, w1, w2]);
    }
  }

  const faceLoops: number[][] = new Array(shape.faces);
  for (let f = 0; f < shape.faces; f++) {
    faceLoops[f] = reconstructBoundaryLoop(faceTriangles[f]!, coords);
  }

  const faceValues: number[] = Array.from(shape.faceValues);

  if (shape.faces === 4) {
    return {
      faces: shape.faces,
      vertices,
      faceLoops,
      extraLoops,
      faceValues,
      faceNormals: Array.from(shape.faceNormals),
    };
  }

  return {
    faces: shape.faces,
    vertices,
    faceLoops,
    extraLoops,
    faceValues,
  };
}

export function decodeBakedShape(baked: BakedDieShape): DieShapeGeometry {
  const faces = baked.faces;
  const builder = createMeshBuilder();
  const faceCenters = new Float32Array(faces * 3);
  const faceNormals = new Float32Array(faces * 3);
  const faceValues = new Uint16Array(faces);

  const getVertex = (idx: number): MutableVec3 => [
    baked.vertices[idx * 3]!,
    baked.vertices[idx * 3 + 1]!,
    baked.vertices[idx * 3 + 2]!,
  ];

  const hasCustomNormals =
    baked.faceNormals !== undefined && baked.faceNormals.length >= faces * 3;

  for (let f = 0; f < faces; f++) {
    const loop = baked.faceLoops[f]!;
    const points: MutableVec3[] = new Array(loop.length);
    for (let k = 0; k < loop.length; k++) {
      points[k] = getVertex(loop[k]!);
    }

    const outwardNormal = computePolygonNormal(points);
    const center = computePolygonCenter(points);

    faceCenters[f * 3] = center[0];
    faceCenters[f * 3 + 1] = center[1];
    faceCenters[f * 3 + 2] = center[2];

    if (hasCustomNormals) {
      const custom = vec3Normalize([
        baked.faceNormals![f * 3]!,
        baked.faceNormals![f * 3 + 1]!,
        baked.faceNormals![f * 3 + 2]!,
      ]);
      faceNormals[f * 3] = custom[0];
      faceNormals[f * 3 + 1] = custom[1];
      faceNormals[f * 3 + 2] = custom[2];
    } else {
      faceNormals[f * 3] = outwardNormal[0];
      faceNormals[f * 3 + 1] = outwardNormal[1];
      faceNormals[f * 3 + 2] = outwardNormal[2];
    }

    faceValues[f] = baked.faceValues[f]!;
    pushPolygon(builder, points, outwardNormal, f);
  }

  for (let e = 0; e < baked.extraLoops.length; e++) {
    const loop = baked.extraLoops[e]!;
    if (loop.length < 3) {
      continue;
    }
    const points: MutableVec3[] = new Array(loop.length);
    for (let k = 0; k < loop.length; k++) {
      points[k] = getVertex(loop[k]!);
    }
    const outwardNormal = computePolygonNormal(points);
    pushPolygon(builder, points, outwardNormal, NON_FACE_INDEX);
  }

  return {
    faces,
    positions: new Float32Array(builder.positions),
    normals: new Float32Array(builder.normals),
    faceIndex: new Uint16Array(builder.faceIndex),
    faceCenters,
    faceNormals,
    faceValues,
    indices: new Uint32Array(builder.indices),
  };
}

// ---------------------------------------------------------------------------
// Main generation, caching, and runtime query exports
// ---------------------------------------------------------------------------

export function generateDieShape(n: number): DieShapeGeometry {
  if (!Number.isInteger(n) || n < 2 || n > GEOMETRY_FACE_CUTOFF) {
    throw new RangeError(
      `Face count must be an integer between 2 and ${GEOMETRY_FACE_CUTOFF}, received ${n}.`,
    );
  }

  switch (n) {
    case 2:
      return generateCoinShape();
    case 3:
      return generateTriangularPrismShape();
    case 4:
      return generateTetrahedronShape();
    case 6:
      return generateCubeShape();
    case 8:
      return generateOctahedronShape();
    case 10:
      return generateTrapezohedron10Shape();
    case 12:
      return generateDodecahedronShape();
    case 20:
      return generateIcosahedronShape();
    default: {
      if (n % 2 === 0) {
        const normals = generateEvenGenericNormals(n);
        const polygons = intersectHalfSpaces(normals);
        return buildGeometryFromPolygons(normals, polygons, sequentialValues(n));
      }
      const normals = generateOddGenericNormals(n);
      const polygons = intersectHalfSpaces(normals);
      const values = assignSpreadFaceValues(polygons);
      return buildGeometryFromPolygons(normals, polygons, values);
    }
  }
}

export function registerPrebakedShapes(shapes: readonly BakedDieShape[]): void {
  for (let i = 0; i < shapes.length; i++) {
    const baked = shapes[i]!;
    const decoded = decodeBakedShape(baked);
    prebakedShapes.set(baked.faces, decoded);
    shapeLruCache.delete(baked.faces);
  }
}

export function getDieShape(n: number): DieShapeGeometry {
  const prebaked = prebakedShapes.get(n);
  if (prebaked !== undefined) {
    return prebaked;
  }

  const cached = shapeLruCache.get(n);
  if (cached !== undefined) {
    // Move entry to most-recently-used position.
    shapeLruCache.delete(n);
    shapeLruCache.set(n, cached);
    return cached;
  }

  const generated = generateDieShape(n);
  if (shapeLruCache.size >= DEFAULT_LRU_CAPACITY) {
    const oldestKey = shapeLruCache.keys().next().value;
    if (oldestKey !== undefined) {
      shapeLruCache.delete(oldestKey);
    }
  }
  shapeLruCache.set(n, generated);
  return generated;
}

export function clearShapeLruCache(): void {
  shapeLruCache.clear();
}

export function getShapeLruStats(): { size: number; capacity: number; prebakedCount: number } {
  return {
    size: shapeLruCache.size,
    capacity: DEFAULT_LRU_CAPACITY,
    prebakedCount: prebakedShapes.size,
  };
}

export function extractUniqueVertices(shape: DieShapeGeometry): Float32Array {
  const { coords } = weldPositions(shape.positions, WELD_TOLERANCE);
  const result = new Float32Array(coords.length * 3);
  for (let i = 0; i < coords.length; i++) {
    const c = coords[i]!;
    result[i * 3] = c[0];
    result[i * 3 + 1] = c[1];
    result[i * 3 + 2] = c[2];
  }
  return result;
}

export function computeFaceUpQuatForShape(
  shape: DieShapeGeometry,
  currentQuat: Quat,
  targetFace: number,
): [number, number, number, number] {
  const q = quatNormalize(currentQuat);
  let faceIdx = 0;
  for (let f = 0; f < shape.faces; f++) {
    if (shape.faceValues[f] === targetFace) {
      faceIdx = f;
      break;
    }
  }

  const localNormal = vec3Normalize([
    shape.faceNormals[faceIdx * 3] ?? 0,
    shape.faceNormals[faceIdx * 3 + 1] ?? 1,
    shape.faceNormals[faceIdx * 3 + 2] ?? 0,
  ]);
  const worldNormal = vec3Normalize(rotateVec3ByQuat(localNormal, q));
  const delta = quatFromUnitVectors(worldNormal, WORLD_UP);
  return quatNormalize(quatMultiply(delta, q));
}

export function computeSphereUpQuat(currentQuat: Quat): [number, number, number, number] {
  const q = quatNormalize(currentQuat);
  const worldUp = vec3Normalize(rotateVec3ByQuat(WORLD_UP, q));
  const delta = quatFromUnitVectors(worldUp, WORLD_UP);
  return quatNormalize(quatMultiply(delta, q));
}

export function readTopFaceForShape(shape: DieShapeGeometry, quat: Quat): number {
  const q = quatNormalize(quat);
  let bestFace = 0;
  let bestY = -Infinity;

  for (let f = 0; f < shape.faces; f++) {
    const localNormal: Vec3 = [
      shape.faceNormals[f * 3]!,
      shape.faceNormals[f * 3 + 1]!,
      shape.faceNormals[f * 3 + 2]!,
    ];
    const rotated = rotateVec3ByQuat(localNormal, q);
    if (rotated[1] > bestY) {
      bestY = rotated[1];
      bestFace = f;
    }
  }

  return shape.faceValues[bestFace] ?? 1;
}
