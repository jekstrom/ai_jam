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

/** Shared atlas layout. One texture serves every face count and the sphere labels. */
export const ATLAS_COLS = 16;
export const ATLAS_ROWS = 12;
export const NUMBER_COLS = 10;
export const GLYPH_ROW = 10;
export const BLANK_CELL = 100;

export const GLYPH_BLANK = 0;
export const GLYPH_DIGIT0 = 1;
export const GLYPH_DOT = 11;
export const GLYPH_E = 12;
export const GLYPH_PLUS = 13;
export const GLYPH_MINUS = 14;
export const GLYPH_SUFFIX_START = 15;

const SUFFIX_GLYPHS = ['K', 'M', 'B', 'T', 'Q', 'a', 'i', 'S', 'x', 'p', 'O', 'c', 'N', 'o', 'D'];
const SUFFIXES = ['', 'K', 'M', 'B', 'T', 'Qa', 'Qi', 'Sx', 'Sp', 'Oc', 'No', 'Dc'];

export const MAX_LABEL_GLYPHS = 20;

function cellOrigin(cell: number): { col: number; row: number } {
  return { col: cell % ATLAS_COLS, row: Math.floor(cell / ATLAS_COLS) };
}

/**
 * Builds the shared number and digit atlas in code.
 * Cells 0..99 show the numbers 1..100. Cell 100 is blank.
 * The glyph row holds digits and the symbols used by formatted big numbers.
 */
export function createDiceAtlasTexture(): THREE.CanvasTexture {
  const cellSize = 64;
  const canvas = document.createElement('canvas');
  canvas.width = cellSize * ATLAS_COLS;
  canvas.height = cellSize * ATLAS_ROWS;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not create the dice atlas canvas.');

  ctx.fillStyle = '#e7e1d3';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  for (let value = 1; value <= 100; value++) {
    const cell = value - 1;
    const { col, row } = cellOrigin(cell);
    const x = col * cellSize;
    const y = row * cellSize;
    ctx.fillStyle = '#f4efe4';
    ctx.fillRect(x + 1, y + 1, cellSize - 2, cellSize - 2);
    ctx.fillStyle = '#171310';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const label = String(value);
    ctx.font = label.length >= 3 ? 'bold 26px Georgia, serif' : 'bold 34px Georgia, serif';
    ctx.fillText(label, x + cellSize / 2, y + cellSize / 2 + 1);
    if (value === 6 || value === 9) {
      ctx.fillRect(x + cellSize / 2 - 10, y + cellSize / 2 + 16, 20, 3);
    }
  }

  const blank = cellOrigin(BLANK_CELL);
  ctx.fillStyle = '#efe8da';
  ctx.fillRect(blank.col * cellSize, blank.row * cellSize, cellSize, cellSize);

  const glyphs = ['', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.', 'e', '+', '-', ...SUFFIX_GLYPHS];
  for (let i = 0; i < glyphs.length; i++) {
    const col = i % ATLAS_COLS;
    const row = GLYPH_ROW + Math.floor(i / ATLAS_COLS);
    const x = col * cellSize;
    const y = row * cellSize;
    ctx.fillStyle = '#f7f3ea';
    ctx.fillRect(x, y, cellSize, cellSize);
    if (!glyphs[i]) continue;
    ctx.fillStyle = '#14110e';
    ctx.font = 'bold 42px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(glyphs[i], x + cellSize / 2, y + cellSize / 2 + 1);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function glyphForChar(ch: string): number {
  if (ch >= '0' && ch <= '9') return GLYPH_DIGIT0 + (ch.charCodeAt(0) - 48);
  if (ch === '.') return GLYPH_DOT;
  if (ch === 'e') return GLYPH_E;
  if (ch === '+') return GLYPH_PLUS;
  if (ch === '-') return GLYPH_MINUS;
  const suffix = SUFFIX_GLYPHS.indexOf(ch);
  if (suffix >= 0) return GLYPH_SUFFIX_START + suffix;
  return GLYPH_BLANK;
}

const digitScratch = new Uint8Array(24);
const fracScratch = new Uint8Array(8);

function writeDigit(out: Uint8Array, offset: number, count: number, digit: number): number {
  if (count < MAX_LABEL_GLYPHS) out[offset + count] = GLYPH_DIGIT0 + digit;
  return count + 1;
}

function writeInt(out: Uint8Array, offset: number, count: number, value: number): number {
  let v = Math.max(0, Math.trunc(value));
  let n = 0;
  if (v === 0) {
    digitScratch[n++] = 0;
  } else {
    while (v > 0 && n < digitScratch.length) {
      digitScratch[n++] = v % 10;
      v = Math.floor(v / 10);
    }
  }
  for (let i = n - 1; i >= 0; i--) count = writeDigit(out, offset, count, digitScratch[i]);
  return count;
}

/** Writes a fixed-decimal number and trims trailing zeros, matching the shared formatter's trimmed fixed decimals. */
function writeFixedTrim(out: Uint8Array, offset: number, count: number, value: number, decimals: number): number {
  const scale = Math.pow(10, decimals);
  const rounded = Math.round(Math.abs(value) * scale);
  const whole = Math.floor(rounded / scale);
  let frac = rounded - whole * scale;
  count = writeInt(out, offset, count, whole);
  if (decimals <= 0 || frac === 0) return count;
  const fracDigits = fracScratch;
  for (let i = decimals - 1; i >= 0; i--) {
    fracDigits[i] = frac % 10;
    frac = Math.floor(frac / 10);
  }
  let last = decimals - 1;
  while (last >= 0 && fracDigits[last] === 0) last--;
  if (last < 0) return count;
  if (count < MAX_LABEL_GLYPHS) out[offset + count] = GLYPH_DOT;
  count += 1;
  for (let i = 0; i <= last; i++) count = writeDigit(out, offset, count, fracDigits[i]);
  return count;
}

function writeGlyph(out: Uint8Array, offset: number, count: number, glyph: number): number {
  if (count < MAX_LABEL_GLYPHS) out[offset + count] = glyph;
  return count + 1;
}

function suffixGlyphs(tier: number, out: Uint8Array, offset: number, count: number): number {
  const suffix = SUFFIXES[tier] ?? '';
  for (let i = 0; i < suffix.length; i++) count = writeGlyph(out, offset, count, glyphForChar(suffix[i]));
  return count;
}

/**
 * Writes the shared big-number display into glyph codes without allocating.
 * The text matches formatBigNum({ mantissa, exp10 }, 2).
 */
export function encodeBigNumGlyphs(mantissa: number, exp10: number, out: Uint8Array, offset: number): number {
  let m = mantissa;
  let e = Math.trunc(exp10);
  if (!Number.isFinite(m) || !Number.isFinite(e) || m === 0) {
    out[offset] = GLYPH_DIGIT0;
    for (let i = 1; i < MAX_LABEL_GLYPHS; i++) out[offset + i] = GLYPH_BLANK;
    return 1;
  }
  const sign = m < 0 ? -1 : 1;
  let absM = Math.abs(m);
  if (absM >= 10 || absM < 1) {
    const shift = Math.floor(Math.log10(absM));
    if (Number.isFinite(shift)) {
      absM /= Math.pow(10, shift);
      e += shift;
    }
  }
  if (absM >= 10) {
    absM /= 10;
    e += 1;
  } else if (absM < 1 && absM > 0) {
    absM *= 10;
    e -= 1;
  }
  m = sign * absM;

  let count = 0;
  if (sign < 0) count = writeGlyph(out, offset, count, GLYPH_MINUS);
  const d = 2;
  if (e >= 0 && e < 3) {
    const val = m * Math.pow(10, e);
    if (Number.isInteger(val)) count = writeInt(out, offset, count, Math.abs(val));
    else count = writeFixedTrim(out, offset, count, val, d);
  } else if (e >= 3 && e < SUFFIXES.length * 3) {
    const tier = Math.floor(e / 3);
    const scaled = m * Math.pow(10, e - tier * 3);
    count = writeFixedTrim(out, offset, count, scaled, d);
    count = suffixGlyphs(tier, out, offset, count);
  } else {
    count = writeFixedTrimKeep(out, offset, count, m, d);
    count = writeGlyph(out, offset, count, GLYPH_E);
    if (e >= 0) count = writeGlyph(out, offset, count, GLYPH_PLUS);
    else count = writeGlyph(out, offset, count, GLYPH_MINUS);
    count = writeInt(out, offset, count, Math.abs(e));
  }
  const written = Math.min(count, MAX_LABEL_GLYPHS);
  for (let i = written; i < MAX_LABEL_GLYPHS; i++) out[offset + i] = GLYPH_BLANK;
  return written;
}

/** mantissa.toFixed(2) keeps trailing zeros. */
function writeFixedTrimKeep(out: Uint8Array, offset: number, count: number, value: number, decimals: number): number {
  const scale = Math.pow(10, decimals);
  const rounded = Math.round(Math.abs(value) * scale);
  const whole = Math.floor(rounded / scale);
  let frac = rounded - whole * scale;
  count = writeInt(out, offset, count, whole);
  if (count < MAX_LABEL_GLYPHS) out[offset + count] = GLYPH_DOT;
  count += 1;
  const fracDigits = fracScratch;
  for (let i = decimals - 1; i >= 0; i--) {
    fracDigits[i] = frac % 10;
    frac = Math.floor(frac / 10);
  }
  for (let i = 0; i < decimals; i++) count = writeDigit(out, offset, count, fracDigits[i]);
  return count;
}

function writeSphereTarget(
  spherePos: Float32Array,
  sphereNrm: Float32Array,
  i: number,
  x: number,
  y: number,
  z: number,
  radius: number,
): void {
  const len = Math.hypot(x, y, z) || 1;
  spherePos[i * 3] = (x / len) * radius;
  spherePos[i * 3 + 1] = (y / len) * radius;
  spherePos[i * 3 + 2] = (z / len) * radius;
  sphereNrm[i * 3] = x / len;
  sphereNrm[i * 3 + 1] = y / len;
  sphereNrm[i * 3 + 2] = z / len;
}

function createEngineDieGeometry(bucket: number): THREE.BufferGeometry {
  const shape = getDieShape(bucket);
  const count = shape.indices.length;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  const spherePos = new Float32Array(count * 3);
  const sphereNrm = new Float32Array(count * 3);
  const radius = 0.52;

  for (let i = 0; i < count; i++) {
    const v = shape.indices[i];
    const f = shape.faceIndex[v];
    const x = shape.positions[v * 3];
    const y = shape.positions[v * 3 + 1];
    const z = shape.positions[v * 3 + 2];
    positions[i * 3] = x;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = z;
    normals[i * 3] = shape.normals[v * 3];
    normals[i * 3 + 1] = shape.normals[v * 3 + 1];
    normals[i * 3 + 2] = shape.normals[v * 3 + 2];
    writeSphereTarget(spherePos, sphereNrm, i, x, y, z, radius);

    const numbered = f !== 0xffff && f < shape.faceValues.length;
    const value = numbered ? shape.faceValues[f] : 0;
    const cell = numbered ? Math.max(0, Math.min(99, value - 1)) : BLANK_CELL;
    const cx = cell % ATLAS_COLS;
    const cy = Math.floor(cell / ATLAS_COLS);

    if (!numbered) {
      uvs[i * 2] = (cx + 0.5) / ATLAS_COLS;
      uvs[i * 2 + 1] = 1 - (cy + 0.5) / ATLAS_ROWS;
      continue;
    }

    const nx = shape.faceNormals[f * 3];
    const ny = shape.faceNormals[f * 3 + 1];
    const nz = shape.faceNormals[f * 3 + 2];
    let ux: number, uy: number, uz: number;
    if (Math.abs(ny) < 0.9) {
      ux = nz; uy = 0; uz = -nx;
    } else {
      ux = ny; uy = -nx; uz = 0;
    }
    const ul = Math.hypot(ux, uy, uz) || 1;
    ux /= ul; uy /= ul; uz /= ul;
    const vx = ny * uz - nz * uy;
    const vy = nz * ux - nx * uz;
    const vz = nx * uy - ny * ux;

    let extent = 0;
    const centerX = shape.faceCenters[f * 3];
    const centerY = shape.faceCenters[f * 3 + 1];
    const centerZ = shape.faceCenters[f * 3 + 2];
    for (let k = 0; k < shape.faceIndex.length; k++) {
      if (shape.faceIndex[k] !== f) continue;
      const dx = shape.positions[k * 3] - centerX;
      const dy = shape.positions[k * 3 + 1] - centerY;
      const dz = shape.positions[k * 3 + 2] - centerZ;
      extent = Math.max(extent, Math.abs(dx * ux + dy * uy + dz * uz), Math.abs(dx * vx + dy * vy + dz * vz));
    }
    const dx = x - centerX;
    const dy = y - centerY;
    const dz = z - centerZ;
    const su = (dx * ux + dy * uy + dz * uz) / (extent || 1);
    const sv = (dx * vx + dy * vy + dz * vz) / (extent || 1);
    const spread = bucket === 6 ? 0.42 : 0.34;
    uvs[i * 2] = (cx + 0.5 + su * spread) / ATLAS_COLS;
    uvs[i * 2 + 1] = 1 - (cy + 0.5 - sv * spread) / ATLAS_ROWS;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setAttribute('aSpherePos', new THREE.BufferAttribute(spherePos, 3));
  geom.setAttribute('aSphereNormal', new THREE.BufferAttribute(sphereNrm, 3));
  return geom;
}

function createSphereGeometry(radius = 0.52): THREE.BufferGeometry {
  const raw = new THREE.SphereGeometry(radius, 24, 16);
  const geom = raw.index ? raw.toNonIndexed() : raw;
  const pos = geom.getAttribute('position');
  const spherePos = new Float32Array(pos.count * 3);
  const sphereNrm = new Float32Array(pos.count * 3);
  const uvs = new Float32Array(pos.count * 2);
  const blank = cellOrigin(BLANK_CELL);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    writeSphereTarget(spherePos, sphereNrm, i, x, y, z, radius);
    uvs[i * 2] = (blank.col + 0.5) / ATLAS_COLS;
    uvs[i * 2 + 1] = 1 - (blank.row + 0.5) / ATLAS_ROWS;
  }
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setAttribute('aSpherePos', new THREE.BufferAttribute(spherePos, 3));
  geom.setAttribute('aSphereNormal', new THREE.BufferAttribute(sphereNrm, 3));
  return geom;
}

export function createGeometryForBucket(bucket: number, radius = 0.52): THREE.BufferGeometry {
  if (bucket === SPHERE_FACE_BUCKET || bucket < 2 || bucket > 100) {
    return createSphereGeometry(radius);
  }
  return createEngineDieGeometry(bucket);
}
