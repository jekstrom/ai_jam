import { DIE_TYPES, DIE_TYPE_INDEX, type DieType } from '../game/core/diceRoll.ts';
import type { DieShapeGeometry } from './handoff.ts';

export type Vec3 = readonly [number, number, number];
export type Quat = readonly [number, number, number, number]; // [qx, qy, qz, qw]

export interface PolyhedronSpec {
  readonly type: DieType;
  readonly typeIndex: number;
  readonly sides: number;
  /** Flat xyz vertex positions for Rapier ColliderDesc.convexHull. */
  readonly vertices: Float32Array;
  /** Unit local vectors that point along +Y when each face (1..sides) is showing. */
  readonly faceNormals: readonly Vec3[];
}

const PHI = (1 + Math.sqrt(5)) / 2;
const INV_PHI = 1 / PHI;

function normalizeVec3(x: number, y: number, z: number): Vec3 {
  const len = Math.hypot(x, y, z);
  if (len < 1e-9) return [0, 1, 0];
  return [x / len, y / len, z / len];
}

function scaleVertices(pts: readonly Vec3[], radius: number): Float32Array {
  const out = new Float32Array(pts.length * 3);
  for (let i = 0; i < pts.length; i++) {
    const [x, y, z] = pts[i];
    const len = Math.hypot(x, y, z) || 1;
    out[i * 3] = (x / len) * radius;
    out[i * 3 + 1] = (y / len) * radius;
    out[i * 3 + 2] = (z / len) * radius;
  }
  return out;
}

function buildD4(): PolyhedronSpec {
  const raw: Vec3[] = [
    [1, 1, 1],
    [1, -1, -1],
    [-1, 1, -1],
    [-1, -1, 1],
  ];
  const vertices = scaleVertices(raw, 0.52);
  // On a d4, the result is read at the top apex; each vertex direction is a face's +Y vector.
  const faceNormals = raw.map(([x, y, z]) => normalizeVec3(x, y, z));
  return { type: 'd4', typeIndex: DIE_TYPE_INDEX.d4, sides: 4, vertices, faceNormals };
}

function buildD6(): PolyhedronSpec {
  const h = 0.42;
  const vertices = new Float32Array([
    -h, -h, -h,
     h, -h, -h,
     h,  h, -h,
    -h,  h, -h,
    -h, -h,  h,
     h, -h,  h,
     h,  h,  h,
    -h,  h,  h,
  ]);
  // Standard opposite faces sum to 7: 1↔6, 2↔5, 3↔4.
  const faceNormals: Vec3[] = [
    [0, 1, 0],
    [0, 0, 1],
    [1, 0, 0],
    [-1, 0, 0],
    [0, 0, -1],
    [0, -1, 0],
  ];
  return { type: 'd6', typeIndex: DIE_TYPE_INDEX.d6, sides: 6, vertices, faceNormals };
}

function buildD8(): PolyhedronSpec {
  const r = 0.52;
  const vertices = new Float32Array([
     r,  0,  0,
    -r,  0,  0,
     0,  r,  0,
     0, -r,  0,
     0,  0,  r,
     0,  0, -r,
  ]);
  const faceNormals: Vec3[] = [
    normalizeVec3(1, 1, 1),
    normalizeVec3(-1, 1, 1),
    normalizeVec3(-1, 1, -1),
    normalizeVec3(1, 1, -1),
    normalizeVec3(1, -1, 1),
    normalizeVec3(-1, -1, 1),
    normalizeVec3(-1, -1, -1),
    normalizeVec3(1, -1, -1),
  ];
  return { type: 'd8', typeIndex: DIE_TYPE_INDEX.d8, sides: 8, vertices, faceNormals };
}

function buildD10(): PolyhedronSpec {
  // Pentagonal trapezohedron: 2 poles + 2 staggered rings of 5 vertices.
  const poleY = 0.52;
  const ringR = 0.48;
  const ringY = 0.08;
  const topPole: Vec3 = [0, poleY, 0];
  const botPole: Vec3 = [0, -poleY, 0];
  const upper: Vec3[] = [];
  const lower: Vec3[] = [];

  for (let k = 0; k < 5; k++) {
    const aUpper = (k * 2 * Math.PI) / 5;
    const aLower = aUpper + Math.PI / 5;
    upper.push([Math.cos(aUpper) * ringR, ringY, Math.sin(aUpper) * ringR]);
    lower.push([Math.cos(aLower) * ringR, -ringY, Math.sin(aLower) * ringR]);
  }

  const allPts: Vec3[] = [topPole, botPole, ...upper, ...lower];
  const vertices = new Float32Array(allPts.length * 3);
  for (let i = 0; i < allPts.length; i++) {
    vertices[i * 3] = allPts[i][0];
    vertices[i * 3 + 1] = allPts[i][1];
    vertices[i * 3 + 2] = allPts[i][2];
  }

  const outwardNormal = (a: Vec3, b: Vec3, c: Vec3): Vec3 => {
    const abx = b[0] - a[0];
    const aby = b[1] - a[1];
    const abz = b[2] - a[2];
    const acx = c[0] - a[0];
    const acy = c[1] - a[1];
    const acz = c[2] - a[2];
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const cx = (a[0] + b[0] + c[0]) / 3;
    const cy = (a[1] + b[1] + c[1]) / 3;
    const cz = (a[2] + b[2] + c[2]) / 3;
    if (nx * cx + ny * cy + nz * cz < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    return normalizeVec3(nx, ny, nz);
  };

  const faceNormals: Vec3[] = [];
  for (let k = 0; k < 5; k++) {
    faceNormals.push(outwardNormal(topPole, upper[k], upper[(k + 1) % 5]));
  }
  for (let k = 0; k < 5; k++) {
    faceNormals.push(outwardNormal(botPole, lower[k], lower[(k + 1) % 5]));
  }
  return { type: 'd10', typeIndex: DIE_TYPE_INDEX.d10, sides: 10, vertices, faceNormals };
}

function icosahedronDirs(): Vec3[] {
  const pts: Vec3[] = [];
  for (const s1 of [-1, 1]) {
    for (const s2 of [-1, 1]) {
      pts.push(normalizeVec3(0, s1 * PHI, s2 * 1));
      pts.push(normalizeVec3(s1 * PHI, s2 * 1, 0));
      pts.push(normalizeVec3(s1 * 1, 0, s2 * PHI));
    }
  }
  return pts;
}

function dodecahedronDirs(): Vec3[] {
  const pts: Vec3[] = [];
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        pts.push(normalizeVec3(sx, sy, sz));
      }
    }
  }
  for (const s1 of [-1, 1]) {
    for (const s2 of [-1, 1]) {
      pts.push(normalizeVec3(0, s1 * INV_PHI, s2 * PHI));
      pts.push(normalizeVec3(s1 * INV_PHI, s2 * PHI, 0));
      pts.push(normalizeVec3(s1 * PHI, 0, s2 * INV_PHI));
    }
  }
  return pts;
}

function buildD12(): PolyhedronSpec {
  const dodec = dodecahedronDirs();
  const vertices = scaleVertices(dodec, 0.52);
  const faceNormals = icosahedronDirs();
  return { type: 'd12', typeIndex: DIE_TYPE_INDEX.d12, sides: 12, vertices, faceNormals };
}

function buildD20(): PolyhedronSpec {
  const icosa = icosahedronDirs();
  const vertices = scaleVertices(icosa, 0.52);
  const faceNormals = dodecahedronDirs();
  return { type: 'd20', typeIndex: DIE_TYPE_INDEX.d20, sides: 20, vertices, faceNormals };
}

export const POLYHEDRA: readonly PolyhedronSpec[] = Object.freeze([
  buildD4(),
  buildD6(),
  buildD8(),
  buildD10(),
  buildD12(),
  buildD20(),
]);

export function getPolyhedron(type: DieType | number): PolyhedronSpec {
  const idx = typeof type === 'number' ? type : DIE_TYPE_INDEX[type];
  return POLYHEDRA[Math.max(0, Math.min(DIE_TYPES.length - 1, idx))];
}

/** Rotates vector v by unit quaternion q = [qx, qy, qz, qw]. */
export function rotateVecByQuat(v: Vec3, q: Quat): Vec3 {
  const [vx, vy, vz] = v;
  const [qx, qy, qz, qw] = q;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

export function normalizeQuat(q: Quat): Quat {
  const len = Math.hypot(q[0], q[1], q[2], q[3]);
  if (len < 1e-9) return [0, 0, 0, 1];
  return [q[0] / len, q[1] / len, q[2] / len, q[3] / len];
}

export function mulQuat(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return normalizeQuat([
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ]);
}

/** Shortest-arc quaternion rotating unit vector 'from' to unit vector 'to'. */
export function shortestArcQuat(from: Vec3, to: Vec3): Quat {
  const dot = from[0] * to[0] + from[1] * to[1] + from[2] * to[2];
  if (dot > 0.999999) {
    return [0, 0, 0, 1];
  }
  if (dot < -0.999999) {
    // 180-degree rotation around any axis orthogonal to 'from'.
    const ref: Vec3 = Math.abs(from[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
    const ax = from[1] * ref[2] - from[2] * ref[1];
    const ay = from[2] * ref[0] - from[0] * ref[2];
    const az = from[0] * ref[1] - from[1] * ref[0];
    const [nx, ny, nz] = normalizeVec3(ax, ay, az);
    return [nx, ny, nz, 0];
  }
  const cx = from[1] * to[2] - from[2] * to[1];
  const cy = from[2] * to[0] - from[0] * to[2];
  const cz = from[0] * to[1] - from[1] * to[0];
  return normalizeQuat([cx, cy, cz, 1 + dot]);
}

/** Spherical linear interpolation between two unit quaternions. */
export function slerpQuat(a: Quat, b: Quat, t: number): Quat {
  const clamped = Math.max(0, Math.min(1, t));
  let [bx, by, bz, bw] = b;
  let dot = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (dot < 0) {
    dot = -dot;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  if (dot > 0.9995) {
    return normalizeQuat([
      a[0] + clamped * (bx - a[0]),
      a[1] + clamped * (by - a[1]),
      a[2] + clamped * (bz - a[2]),
      a[3] + clamped * (bw - a[3]),
    ]);
  }
  const theta0 = Math.acos(Math.min(1, dot));
  const sinTheta0 = Math.sin(theta0);
  const theta = theta0 * clamped;
  const s0 = Math.sin(theta0 - theta) / sinTheta0;
  const s1 = Math.sin(theta) / sinTheta0;
  return normalizeQuat([
    s0 * a[0] + s1 * bx,
    s0 * a[1] + s1 * by,
    s0 * a[2] + s1 * bz,
    s0 * a[3] + s1 * bw,
  ]);
}

/** @hotpath Spherical interpolation writing into a caller-owned quaternion tuple. */
export function slerpQuatInto(a: Quat, b: Quat, t: number, out: [number, number, number, number]): void {
  const clamped = Math.max(0, Math.min(1, t));
  let bx = b[0];
  let by = b[1];
  let bz = b[2];
  let bw = b[3];
  let dot = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (dot < 0) {
    dot = -dot;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  let x: number;
  let y: number;
  let z: number;
  let w: number;
  if (dot > 0.9995) {
    x = a[0] + clamped * (bx - a[0]);
    y = a[1] + clamped * (by - a[1]);
    z = a[2] + clamped * (bz - a[2]);
    w = a[3] + clamped * (bw - a[3]);
  } else {
    const theta0 = Math.acos(Math.min(1, dot));
    const sinTheta0 = Math.sin(theta0);
    const theta = theta0 * clamped;
    const s0 = Math.sin(theta0 - theta) / sinTheta0;
    const s1 = Math.sin(theta) / sinTheta0;
    x = s0 * a[0] + s1 * bx;
    y = s0 * a[1] + s1 * by;
    z = s0 * a[2] + s1 * bz;
    w = s0 * a[3] + s1 * bw;
  }
  const len = Math.sqrt(x * x + y * y + z * z + w * w);
  if (len < 1e-9) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    out[3] = 1;
  } else {
    out[0] = x / len;
    out[1] = y / len;
    out[2] = z / len;
    out[3] = w / len;
  }
}

const UP: Vec3 = [0, 1, 0];

/**
 * Computes the target quaternion that aligns the die's chosen face normal with +Y
 * while preserving the die's current yaw via shortest-arc rotation.
 */
export function computeFaceUpQuat(type: DieType | number, currentQuat: Quat, targetFace: number): Quat {
  const spec = getPolyhedron(type);
  const faceIdx = Math.max(0, Math.min(spec.sides - 1, Math.trunc(targetFace) - 1));
  const localNormal = spec.faceNormals[faceIdx];
  const worldNormal = rotateVecByQuat(localNormal, currentQuat);
  const align = shortestArcQuat(worldNormal, UP);
  return mulQuat(align, currentQuat);
}

/**
 * Reads which 1-based face (1..sides) is currently pointing closest to +Y.
 */
export function readTopFace(type: DieType | number, quat: Quat): number {
  const spec = getPolyhedron(type);
  let bestFace = 1;
  let bestDot = -Infinity;
  for (let i = 0; i < spec.faceNormals.length; i++) {
    const world = rotateVecByQuat(spec.faceNormals[i], quat);
    if (world[1] > bestDot) {
      bestDot = world[1];
      bestFace = i + 1;
    }
  }
  return bestFace;
}

/**
 * Orders face normals so opposite faces sum to N + 1:
 * faceNormals[k] and faceNormals[N - 1 - k] are antipodal pairs for symmetric polyhedra (d6, d8, d10, d12, d20).
 */
function orderOppositePairs(normals: readonly Vec3[]): Vec3[] {
  const n = normals.length;
  if (n <= 4 || n % 2 !== 0) {
    return [...normals];
  }
  const used = new Uint8Array(n);
  const firstHalf: Vec3[] = [];
  const secondHalf: Vec3[] = [];

  for (let i = 0; i < n; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const a = normals[i];
    let bestJ = -1;
    let bestDot = Infinity;
    for (let j = i + 1; j < n; j++) {
      if (used[j]) continue;
      const b = normals[j];
      const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      if (d < bestDot) {
        bestDot = d;
        bestJ = j;
      }
    }
    firstHalf.push(a);
    if (bestJ >= 0) {
      used[bestJ] = 1;
      secondHalf.push(normals[bestJ]);
    }
  }
  // Place pair k at index k (face k+1) and index N-1-k (face N-k), so (k+1) + (N-k) = N+1.
  const ordered: Vec3[] = new Array(n);
  for (let k = 0; k < firstHalf.length; k++) {
    ordered[k] = firstHalf[k];
    if (k < secondHalf.length) {
      ordered[n - 1 - k] = secondHalf[k];
    }
  }
  return ordered;
}

const DIE_SHAPE_CACHE = new Map<number, DieShapeGeometry>();

function buildUnitDieShape(spec: PolyhedronSpec): DieShapeGeometry {
  const orderedNormals = orderOppositePairs(spec.faceNormals);
  const nFaces = orderedNormals.length;
  const vCount = spec.vertices.length / 3;

  // Build unit-scale convex faces by collecting vertices that maximize dot(v, faceNormal) for each face.
  const positionsList: number[] = [];
  const normalsList: number[] = [];
  const faceIdxList: number[] = [];
  const indicesList: number[] = [];
  const faceCenters = new Float32Array(nFaces * 3);
  const faceNormalsOut = new Float32Array(nFaces * 3);
  const faceValues = new Uint16Array(nFaces);

  for (let f = 0; f < nFaces; f++) {
    const [nx, ny, nz] = orderedNormals[f];
    faceNormalsOut[f * 3] = nx;
    faceNormalsOut[f * 3 + 1] = ny;
    faceNormalsOut[f * 3 + 2] = nz;
    faceValues[f] = f + 1;

    // For d4, face f corresponds to the face opposite vertex f (whose outward normal is -vertexDir).
    const queryNx = nFaces === 4 ? -nx : nx;
    const queryNy = nFaces === 4 ? -ny : ny;
    const queryNz = nFaces === 4 ? -nz : nz;

    let maxDot = -Infinity;
    for (let i = 0; i < vCount; i++) {
      const d =
        spec.vertices[i * 3] * queryNx +
        spec.vertices[i * 3 + 1] * queryNy +
        spec.vertices[i * 3 + 2] * queryNz;
      if (d > maxDot) maxDot = d;
    }

    const faceVerts: Vec3[] = [];
    const eps = 0.035;
    for (let i = 0; i < vCount; i++) {
      const vx = spec.vertices[i * 3];
      const vy = spec.vertices[i * 3 + 1];
      const vz = spec.vertices[i * 3 + 2];
      const d = vx * queryNx + vy * queryNy + vz * queryNz;
      if (d >= maxDot - eps) {
        faceVerts.push([vx, vy, vz]);
      }
    }

    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const [vx, vy, vz] of faceVerts) {
      cx += vx;
      cy += vy;
      cz += vz;
    }
    const invLen = faceVerts.length > 0 ? 1 / faceVerts.length : 1;
    cx *= invLen;
    cy *= invLen;
    cz *= invLen;
    faceCenters[f * 3] = cx;
    faceCenters[f * 3 + 1] = cy;
    faceCenters[f * 3 + 2] = cz;

    // Order polygon vertices CCW around the face normal.
    const ref: Vec3 = Math.abs(queryNy) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const ux = queryNy * ref[2] - queryNz * ref[1];
    const uy = queryNz * ref[0] - queryNx * ref[2];
    const uz = queryNx * ref[1] - queryNy * ref[0];
    const uLen = Math.hypot(ux, uy, uz) || 1;
    const tx = ux / uLen;
    const ty = uy / uLen;
    const tz = uz / uLen;
    const bx = queryNy * tz - queryNz * ty;
    const by = queryNz * tx - queryNx * tz;
    const bz = queryNx * ty - queryNy * tx;

    faceVerts.sort((a, b) => {
      const da = Math.atan2(
        (a[0] - cx) * bx + (a[1] - cy) * by + (a[2] - cz) * bz,
        (a[0] - cx) * tx + (a[1] - cy) * ty + (a[2] - cz) * tz,
      );
      const db = Math.atan2(
        (b[0] - cx) * bx + (b[1] - cy) * by + (b[2] - cz) * bz,
        (b[0] - cx) * tx + (b[1] - cy) * ty + (b[2] - cz) * tz,
      );
      return da - db;
    });

    const baseVertex = positionsList.length / 3;
    for (const [vx, vy, vz] of faceVerts) {
      positionsList.push(vx, vy, vz);
      normalsList.push(queryNx, queryNy, queryNz);
      faceIdxList.push(f);
    }
    for (let k = 1; k + 1 < faceVerts.length; k++) {
      indicesList.push(baseVertex, baseVertex + k, baseVertex + k + 1);
    }
  }

  return {
    faces: nFaces,
    positions: new Float32Array(positionsList),
    normals: new Float32Array(normalsList),
    faceIndex: new Uint16Array(faceIdxList),
    faceCenters,
    faceNormals: faceNormalsOut,
    faceValues,
    indices: new Uint32Array(indicesList),
  };
}

/**
 * Returns unit-scale typed-array geometry for a die with N faces (d4, d6, d8, d10, d12, d20).
 * Opposite faces on symmetric dice sum to N + 1 and match the face normals snapped up on settle.
 */
export function getDieShape(N: number): DieShapeGeometry {
  const cached = DIE_SHAPE_CACHE.get(N);
  if (cached) return cached;
  const spec = POLYHEDRA.find((p) => p.sides === N);
  if (!spec) {
    throw new Error(`getDieShape(${N}) is only implemented for d4, d6, d8, d10, d12, d20 in this spike.`);
  }
  const shape = buildUnitDieShape(spec);
  DIE_SHAPE_CACHE.set(N, shape);
  return shape;
}
