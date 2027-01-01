import * as THREE from 'three';
import { SPHERE_FACE_BUCKET } from './handoff.ts';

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

function createD10Geometry(radius: number): THREE.BufferGeometry {
  const sides = 10;
  const h = radius * 1.05;
  const belt = radius * 0.14;
  const vertices: number[] = [];
  const ring: THREE.Vector3[] = [];
  for (let i = 0; i < sides; i++) {
    const angle = (i * Math.PI * 2) / sides;
    const y = i % 2 === 0 ? belt : -belt;
    ring.push(new THREE.Vector3(Math.cos(angle) * radius, y, Math.sin(angle) * radius));
  }
  const top = new THREE.Vector3(0, h, 0);
  const bottom = new THREE.Vector3(0, -h, 0);
  const pushTri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => {
    vertices.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  };
  for (let i = 0; i < sides; i++) {
    const curr = ring[i];
    const next = ring[(i + 1) % sides];
    const next2 = ring[(i + 2) % sides];
    if (i % 2 === 0) {
      pushTri(top, next, curr);
      pushTri(top, next2, next);
    } else {
      pushTri(bottom, curr, next);
      pushTri(bottom, next, next2);
    }
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  geom.computeVertexNormals();
  return geom;
}

function assignAtlasFaceUVs(geom: THREE.BufferGeometry, bucket: number): THREE.BufferGeometry {
  const nonIndexed = geom.index ? geom.toNonIndexed() : geom;
  nonIndexed.computeVertexNormals();
  const pos = nonIndexed.getAttribute('position');
  const uvs = new Float32Array(pos.count * 2);
  const cols = 4;
  const rows = 4;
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

export function createGeometryForBucket(bucket: number, radius = 0.52): THREE.BufferGeometry {
  let raw: THREE.BufferGeometry;
  switch (bucket) {
    case 2:
      raw = new THREE.CylinderGeometry(radius * 1.05, radius * 1.05, radius * 0.28, 16);
      break;
    case 3:
      raw = new THREE.CylinderGeometry(radius * 0.95, radius * 0.95, radius * 1.15, 3);
      break;
    case 4:
      raw = new THREE.TetrahedronGeometry(radius * 1.15, 0);
      break;
    case 6:
      raw = new THREE.BoxGeometry(radius * 1.35, radius * 1.35, radius * 1.35);
      break;
    case 8:
      raw = new THREE.OctahedronGeometry(radius * 1.08, 0);
      break;
    case 10:
      raw = createD10Geometry(radius * 1.02);
      break;
    case 12:
      raw = new THREE.DodecahedronGeometry(radius * 1.04, 0);
      break;
    case 20:
      raw = new THREE.IcosahedronGeometry(radius * 1.06, 0);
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

export function createDiceAtlasTexture(): THREE.CanvasTexture {
  const size = 512;
  const cell = size / 4;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not acquire 2D context for dice atlas');

  ctx.fillStyle = '#e7e1d3';
  ctx.fillRect(0, 0, size, size);

  const labels = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '14', '16', '18', '20'];
  for (let i = 0; i < 16; i++) {
    const x = (i % 4) * cell;
    const y = Math.floor(i / 4) * cell;
    const grad = ctx.createLinearGradient(x, y, x + cell, y + cell);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.55, '#e8e2d5');
    grad.addColorStop(1, '#c8bea8');
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, cell, cell);

    ctx.strokeStyle = 'rgba(20, 18, 16, 0.42)';
    ctx.lineWidth = 4;
    ctx.strokeRect(x + 4, y + 4, cell - 8, cell - 8);

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 8, y + 8, cell - 16, cell - 16);

    if (i < 6) {
      const pips = PIP_LAYOUTS[i + 1];
      for (const [px, py] of pips) {
        const cx = x + px * cell;
        const cy = y + py * cell;
        ctx.beginPath();
        ctx.arc(cx, cy, cell * 0.088, 0, Math.PI * 2);
        ctx.fillStyle = '#181412';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(cx - 2, cy - 2, cell * 0.03, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 240, 210, 0.35)';
        ctx.fill();
      }
    } else {
      ctx.fillStyle = '#171310';
      ctx.font = 'bold 54px Georgia, serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(labels[i], x + cell * 0.5, y + cell * 0.54);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}
