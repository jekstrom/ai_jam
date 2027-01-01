import * as THREE from 'three';
import { SPHERE_FACE_BUCKET } from './handoff.ts';
import { getDieShape } from './polyhedra.ts';

/**
 * Distinct pulp-fantasy die colors keyed by faceBucket (extensible to arbitrary N).
 */
export function colorForFaceBucket(bucket: number): readonly [number, number, number] {
  switch (bucket) {
    case 2: return [0.92, 0.78, 0.36];
    case 3: return [0.54, 0.88, 0.78];
    case 4: return [0.24, 0.82, 0.56];
    case 6: return [0.95, 0.88, 0.72];
    case 8: return [0.32, 0.68, 0.96];
    case 10: return [0.72, 0.42, 0.96];
    case 12: return [0.92, 0.34, 0.38];
    case 20: return [0.98, 0.76, 0.24];
    case SPHERE_FACE_BUCKET: return [0.42, 0.96, 0.86];
    default: {
      const h = ((bucket * 47) % 360) / 360;
      const c = new THREE.Color().setHSL(h, 0.68, 0.58);
      return [c.r, c.g, c.b];
    }
  }
}

function assignAtlasFaceUVs(geom: THREE.BufferGeometry, bucket: number): THREE.BufferGeometry {
  const nonIndexed = geom.index ? geom.toNonIndexed() : geom;
  nonIndexed.computeVertexNormals();
  const pos = nonIndexed.getAttribute('position');
  const uvs = new Float32Array(pos.count * 2);
  const cols = ATLAS_COLS;
  const rows = ATLAS_ROWS;
  const baseCell = (bucket * 3) % 16;

  for (let i = 0; i < pos.count; i += 3) {
    const faceIdx = Math.floor(i / 3);
    if (bucket === 6) {
      const isSecond = faceIdx % 2 === 1;
      const quadCell = Math.floor(faceIdx / 2) % 6;
      const qx = quadCell % cols;
      const qy = Math.floor(quadCell / cols);
      const qu0 = (qx + 0.06) / cols;
      const qu1 = (qx + 0.94) / cols;
      const qv0 = 1 - (qy + 0.94) / rows;
      const qv1 = 1 - (qy + 0.06) / rows;
      if (!isSecond) {
        uvs[i * 2] = qu0; uvs[i * 2 + 1] = qv1;
        uvs[(i + 1) * 2] = qu0; uvs[(i + 1) * 2 + 1] = qv0;
        uvs[(i + 2) * 2] = qu1; uvs[(i + 2) * 2 + 1] = qv1;
      } else {
        uvs[i * 2] = qu0; uvs[i * 2 + 1] = qv0;
        uvs[(i + 1) * 2] = qu1; uvs[(i + 1) * 2 + 1] = qv0;
        uvs[(i + 2) * 2] = qu1; uvs[(i + 2) * 2 + 1] = qv1;
      }
    } else {
      const cell = (baseCell + faceIdx) % 16;
      const cx = cell % cols;
      const cy = Math.floor(cell / cols);
      const u0 = (cx + 0.08) / cols;
      const u1 = (cx + 0.92) / cols;
      const v0 = 1 - (cy + 0.92) / rows;
      const v1 = 1 - (cy + 0.08) / rows;
      uvs[i * 2] = (u0 + u1) * 0.5; uvs[i * 2 + 1] = v1;
      uvs[(i + 1) * 2] = u0; uvs[(i + 1) * 2 + 1] = v0;
      uvs[(i + 2) * 2] = u1; uvs[(i + 2) * 2 + 1] = v0;
    }
  }
  nonIndexed.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return nonIndexed;
}

/**
 * Uses the physics engine's geometry, including its physical size, and draws
 * each face's own value from the atlas.
 */
function createEngineDieGeometry(bucket: number): THREE.BufferGeometry {
  const shape = getDieShape(bucket);
  const count = shape.indices.length;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);

  for (let i = 0; i < count; i++) {
    const v = shape.indices[i];
    const f = shape.faceIndex[v];
    const x = shape.positions[v * 3];
    const y = shape.positions[v * 3 + 1];
    const z = shape.positions[v * 3 + 2];
    const nx = shape.normals[v * 3];
    const ny = shape.normals[v * 3 + 1];
    const nz = shape.normals[v * 3 + 2];
    positions[i * 3] = x;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = z;
    normals[i * 3] = nx;
    normals[i * 3 + 1] = ny;
    normals[i * 3 + 2] = nz;

    // Build an orthonormal basis on the face.
    let ux: number, uy: number, uz: number;
    if (Math.abs(ny) < 0.9) {
      // up (0,1,0) cross normal
      ux = nz; uy = 0; uz = -nx;
    } else {
      // (1,0,0) projected, using Z cross normal
      ux = ny; uy = -nx; uz = 0;
    }
    const ul = Math.hypot(ux, uy, uz) || 1;
    ux /= ul; uy /= ul; uz /= ul;
    const vx = ny * uz - nz * uy;
    const vy = nz * ux - nx * uz;
    const vz = nx * uy - ny * ux;

    let extent = 0;
    for (let k = 0; k < shape.faceIndex.length; k++) {
      if (shape.faceIndex[k] !== f) continue;
      const dx = shape.positions[k * 3] - shape.faceCenters[f * 3];
      const dy = shape.positions[k * 3 + 1] - shape.faceCenters[f * 3 + 1];
      const dz = shape.positions[k * 3 + 2] - shape.faceCenters[f * 3 + 2];
      extent = Math.max(extent, Math.abs(dx * ux + dy * uy + dz * uz), Math.abs(dx * vx + dy * vy + dz * vz));
    }
    const dx = x - shape.faceCenters[f * 3];
    const dy = y - shape.faceCenters[f * 3 + 1];
    const dz = z - shape.faceCenters[f * 3 + 2];
    const su = (dx * ux + dy * uy + dz * uz) / (extent || 1);
    const sv = (dx * vx + dy * vy + dz * vz) / (extent || 1);
    const value = shape.faceValues[f];
    const cell = atlasCellForValue(value);
    const cx = cell % ATLAS_COLS;
    const cy = Math.floor(cell / ATLAS_COLS);
    // Inscribed square keeps every projected vertex inside the atlas cell.
    const spread = bucket === 6 ? 0.44 : 0.30;
    uvs[i * 2] = (cx + 0.5 + su * spread) / ATLAS_COLS;
    uvs[i * 2 + 1] = 1 - (cy + 0.5 - sv * spread) / ATLAS_ROWS;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return geom;
}

export function createGeometryForBucket(bucket: number, radius = 0.52): THREE.BufferGeometry {
  if (bucket === 4 || bucket === 6 || bucket === 8 || bucket === 10 || bucket === 12 || bucket === 20) {
    return createEngineDieGeometry(bucket);
  }
  let raw: THREE.BufferGeometry;
  switch (bucket) {
    case 2:
      raw = new THREE.CylinderGeometry(radius * 1.05, radius * 1.05, radius * 0.28, 16);
      break;
    case 3:
      raw = new THREE.CylinderGeometry(radius * 0.95, radius * 0.95, radius * 1.15, 3);
      break;
    case SPHERE_FACE_BUCKET:
      raw = new THREE.SphereGeometry(radius * 1.02, 16, 12);
      break;
    default:
      raw = new THREE.IcosahedronGeometry(radius * 1.04, 1);
      break;
  }
  return assignAtlasFaceUVs(raw, bucket);
}

const PIP_LAYOUTS: Record<number, ReadonlyArray<readonly [number, number]>> = {
  1: [[0.5, 0.5]],
  2: [[0.28, 0.28], [0.72, 0.72]],
  3: [[0.26, 0.26], [0.5, 0.5], [0.74, 0.74]],
  4: [[0.28, 0.28], [0.72, 0.28], [0.28, 0.72], [0.72, 0.72]],
  5: [[0.26, 0.26], [0.74, 0.26], [0.5, 0.5], [0.26, 0.74], [0.74, 0.74]],
  6: [[0.28, 0.24], [0.72, 0.24], [0.28, 0.5], [0.72, 0.5], [0.28, 0.76], [0.72, 0.76]],
};

const ATLAS_COLS = 5;
const ATLAS_ROWS = 4;

function atlasCellForValue(value: number): number {
  return Math.max(0, Math.min(19, value - 1));
}

export function createDiceAtlasTexture(): THREE.CanvasTexture {
  const cellSize = 128;
  const canvas = document.createElement('canvas');
  canvas.width = cellSize * ATLAS_COLS;
  canvas.height = cellSize * ATLAS_ROWS;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not create the dice atlas canvas.');

  ctx.fillStyle = '#e7e1d3';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < ATLAS_COLS * ATLAS_ROWS; i++) {
    const x = (i % ATLAS_COLS) * cellSize;
    const y = Math.floor(i / ATLAS_COLS) * cellSize;
    const grad = ctx.createLinearGradient(x, y, x + cellSize, y + cellSize);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(1, '#d8cfbb');
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, cellSize, cellSize);
    ctx.strokeStyle = 'rgba(20, 18, 16, 0.42)';
    ctx.lineWidth = 4;
    ctx.strokeRect(x + 2, y + 2, cellSize - 4, cellSize - 4);
    ctx.fillStyle = '#171310';
    const value = i + 1;
    if (value <= 6) {
      ctx.beginPath();
      for (const [px, py] of PIP_LAYOUTS[value]) {
        const cx = x + px * cellSize;
        const cy = y + py * cellSize;
        ctx.moveTo(cx + 11, cy);
        ctx.arc(cx, cy, 11, 0, Math.PI * 2);
      }
      ctx.fill();
    } else {
      ctx.font = 'bold 54px Georgia, serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(value), x + cellSize / 2, y + cellSize / 2);
      // Underline values that could be read upside down.
      if (value === 9) ctx.fillRect(x + cellSize / 2 - 14, y + cellSize / 2 + 29, 28, 4);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}
