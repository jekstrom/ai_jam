import './bakedShapesLoader.ts';
import {
  getDieShape,
  computeFaceUpQuatForShape,
  computeSphereUpQuat,
  readTopFaceForShape,
} from './nFaceGeometry.ts';
export {
  getDieShape,
  computeFaceUpQuatForShape,
  computeSphereUpQuat,
  readTopFaceForShape,
};
import { DIE_TYPES, DIE_TYPE_INDEX, type DieType } from '../game/core/diceRoll.ts';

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

/**
 * Computes the target quaternion that aligns the die's chosen face normal with +Y
 * while preserving the die's current yaw via shortest-arc rotation.
 */
export function computeFaceUpQuat(type: DieType | number, currentQuat: Quat, targetFace: number): Quat {
  const spec = getPolyhedron(type);
  return computeFaceUpQuatForShape(getDieShape(spec.sides), currentQuat, targetFace);
}

/**
 * Reads which 1-based face (1..sides) is currently pointing closest to +Y.
 */
export function readTopFace(type: DieType | number, quat: Quat): number {
  const spec = getPolyhedron(type);
  return readTopFaceForShape(getDieShape(spec.sides), quat);
}

/**
 * Orders face normals so opposite faces sum to N + 1:
 * faceNormals[k] and faceNormals[N - 1 - k] are antipodal pairs for symmetric polyhedra (d6, d8, d10, d12, d20).
 */
