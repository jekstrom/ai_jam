/**
 * Minimal GLB (binary glTF 2.0) reader used by model3d.inspect and model3d.list.
 * It reads the JSON chunk and reports triangle count, world-space bounds, materials,
 * textures, animations and skins without any external dependency.
 */
import { ToolExecutionError } from '../core/types.ts';

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;

type Vec3 = [number, number, number];
type Mat4 = number[]; // column-major, 16 values

interface GltfAccessor {
  count?: number;
  min?: number[];
  max?: number[];
  type?: string;
}

interface GltfPrimitive {
  attributes?: Record<string, number>;
  indices?: number;
  material?: number;
  mode?: number;
}

interface GltfMesh {
  name?: string;
  primitives?: GltfPrimitive[];
}

interface GltfNode {
  name?: string;
  mesh?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}

interface GltfMaterial {
  name?: string;
  alphaMode?: string;
  doubleSided?: boolean;
  pbrMetallicRoughness?: {
    baseColorFactor?: number[];
    metallicFactor?: number;
    roughnessFactor?: number;
    baseColorTexture?: { index?: number };
    metallicRoughnessTexture?: { index?: number };
  };
  normalTexture?: { index?: number };
  emissiveTexture?: { index?: number };
}

interface GltfAnimation {
  name?: string;
  samplers?: Array<{ input?: number; output?: number; interpolation?: string }>;
  channels?: Array<{ sampler?: number; target?: { node?: number; path?: string } }>;
}

interface Gltf {
  asset?: { version?: string; generator?: string };
  scene?: number;
  scenes?: Array<{ nodes?: number[] }>;
  nodes?: GltfNode[];
  meshes?: GltfMesh[];
  accessors?: GltfAccessor[];
  materials?: GltfMaterial[];
  textures?: unknown[];
  images?: Array<{ mimeType?: string; name?: string }>;
  animations?: GltfAnimation[];
  skins?: Array<{ name?: string; joints?: number[] }>;
}

export interface GlbSummary {
  gltfVersion: string;
  generator: string | null;
  meshCount: number;
  primitiveCount: number;
  triangleCount: number;
  vertexCount: number;
  bounds: { min: Vec3; max: Vec3; size: Vec3 } | null;
  materials: Array<{
    name: string | null;
    alphaMode: string;
    doubleSided: boolean;
    baseColorFactor: number[] | null;
    metallicFactor: number | null;
    roughnessFactor: number | null;
    hasBaseColorTexture: boolean;
    hasMetallicRoughnessTexture: boolean;
    hasNormalTexture: boolean;
  }>;
  textureCount: number;
  imageCount: number;
  animations: Array<{ name: string | null; channels: number; durationSeconds: number | null }>;
  skinCount: number;
}

export function isGlb(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true) === GLB_MAGIC;
}

export function readGlbJson(bytes: Uint8Array): Gltf {
  if (!isGlb(bytes)) {
    throw new ToolExecutionError('VALIDATION_FAILED', 'File is not a binary glTF (GLB): missing "glTF" header');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(4, true);
  if (version !== 2) {
    throw new ToolExecutionError('VALIDATION_FAILED', `Unsupported GLB container version ${version}; only glTF 2.0 is supported`);
  }
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const chunkLength = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (start + chunkLength > bytes.length) {
      throw new ToolExecutionError('VALIDATION_FAILED', 'GLB chunk extends past the end of the file');
    }
    if (chunkType === CHUNK_JSON) {
      const text = new TextDecoder().decode(bytes.subarray(start, start + chunkLength));
      try {
        return JSON.parse(text) as Gltf;
      } catch {
        throw new ToolExecutionError('VALIDATION_FAILED', 'GLB JSON chunk is not valid JSON');
      }
    }
    offset = start + chunkLength;
  }
  throw new ToolExecutionError('VALIDATION_FAILED', 'GLB file has no JSON chunk');
}

function identity(): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = sum;
    }
  }
  return out;
}

function nodeMatrix(node: GltfNode): Mat4 {
  if (node.matrix && node.matrix.length === 16) return [...node.matrix];
  const [tx, ty, tz] = node.translation ?? [0, 0, 0];
  const [qx, qy, qz, qw] = node.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale ?? [1, 1, 1];
  const xx = qx * qx, yy = qy * qy, zz = qz * qz;
  const xy = qx * qy, xz = qx * qz, yz = qy * qz;
  const wx = qw * qx, wy = qw * qy, wz = qw * qz;
  return [
    (1 - 2 * (yy + zz)) * sx, (2 * (xy + wz)) * sx, (2 * (xz - wy)) * sx, 0,
    (2 * (xy - wz)) * sy, (1 - 2 * (xx + zz)) * sy, (2 * (yz + wx)) * sy, 0,
    (2 * (xz + wy)) * sz, (2 * (yz - wx)) * sz, (1 - 2 * (xx + yy)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

function transformPoint(m: Mat4, p: Vec3): Vec3 {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}

function primitiveTriangles(p: GltfPrimitive, accessors: GltfAccessor[]): { triangles: number; vertices: number } {
  const posIndex = p.attributes?.POSITION;
  const vertices = posIndex !== undefined ? accessors[posIndex]?.count ?? 0 : 0;
  const count = p.indices !== undefined ? accessors[p.indices]?.count ?? 0 : vertices;
  const mode = p.mode ?? 4;
  if (mode === 4) return { triangles: Math.floor(count / 3), vertices };
  if (mode === 5 || mode === 6) return { triangles: Math.max(0, count - 2), vertices };
  return { triangles: 0, vertices };
}

export function summarizeGlb(bytes: Uint8Array): GlbSummary {
  const g = readGlbJson(bytes);
  const accessors = g.accessors ?? [];
  const meshes = g.meshes ?? [];
  const nodes = g.nodes ?? [];

  let triangleCount = 0;
  let vertexCount = 0;
  let primitiveCount = 0;
  for (const mesh of meshes) {
    for (const prim of mesh.primitives ?? []) {
      primitiveCount++;
      const t = primitiveTriangles(prim, accessors);
      triangleCount += t.triangles;
      vertexCount += t.vertices;
    }
  }

  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let anyBounds = false;
  const visit = (nodeIndex: number, parent: Mat4, depth: number): void => {
    const node = nodes[nodeIndex];
    if (!node || depth > 256) return;
    const world = multiply(parent, nodeMatrix(node));
    if (node.mesh !== undefined) {
      for (const prim of meshes[node.mesh]?.primitives ?? []) {
        const posIndex = prim.attributes?.POSITION;
        const acc = posIndex !== undefined ? accessors[posIndex] : undefined;
        if (!acc?.min || !acc.max || acc.min.length < 3 || acc.max.length < 3) continue;
        for (let corner = 0; corner < 8; corner++) {
          const p: Vec3 = [
            (corner & 1 ? acc.max : acc.min)[0],
            (corner & 2 ? acc.max : acc.min)[1],
            (corner & 4 ? acc.max : acc.min)[2],
          ];
          const w = transformPoint(world, p);
          for (let i = 0; i < 3; i++) {
            min[i] = Math.min(min[i], w[i]);
            max[i] = Math.max(max[i], w[i]);
          }
          anyBounds = true;
        }
      }
    }
    for (const child of node.children ?? []) visit(child, world, depth + 1);
  };
  const sceneIndex = g.scene ?? 0;
  const roots = g.scenes?.[sceneIndex]?.nodes ?? nodes.map((_, i) => i).filter((i) => !nodes.some((n) => n.children?.includes(i)));
  for (const root of roots) visit(root, identity(), 0);

  const round = (v: number): number => Math.round(v * 1e6) / 1e6;
  const bounds = anyBounds
    ? {
        min: min.map(round) as Vec3,
        max: max.map(round) as Vec3,
        size: [round(max[0] - min[0]), round(max[1] - min[1]), round(max[2] - min[2])] as Vec3,
      }
    : null;

  return {
    gltfVersion: g.asset?.version ?? 'unknown',
    generator: g.asset?.generator ?? null,
    meshCount: meshes.length,
    primitiveCount,
    triangleCount,
    vertexCount,
    bounds,
    materials: (g.materials ?? []).map((m) => ({
      name: m.name ?? null,
      alphaMode: m.alphaMode ?? 'OPAQUE',
      doubleSided: m.doubleSided ?? false,
      baseColorFactor: m.pbrMetallicRoughness?.baseColorFactor ?? null,
      metallicFactor: m.pbrMetallicRoughness?.metallicFactor ?? null,
      roughnessFactor: m.pbrMetallicRoughness?.roughnessFactor ?? null,
      hasBaseColorTexture: m.pbrMetallicRoughness?.baseColorTexture !== undefined,
      hasMetallicRoughnessTexture: m.pbrMetallicRoughness?.metallicRoughnessTexture !== undefined,
      hasNormalTexture: m.normalTexture !== undefined,
    })),
    textureCount: (g.textures ?? []).length,
    imageCount: (g.images ?? []).length,
    animations: (g.animations ?? []).map((a) => {
      let duration: number | null = null;
      for (const s of a.samplers ?? []) {
        const acc = s.input !== undefined ? accessors[s.input] : undefined;
        const end = acc?.max?.[0];
        if (typeof end === 'number') duration = Math.max(duration ?? 0, end);
      }
      return { name: a.name ?? null, channels: (a.channels ?? []).length, durationSeconds: duration };
    }),
    skinCount: (g.skins ?? []).length,
  };
}
