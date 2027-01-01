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

export const FACE_UV_STRIDE = 32;

/** Half extents enclosing a label fitted inside each face's inscribed circle. */
export function faceLabelEnvelope(value: number): readonly [number, number] {
  if (value >= 100) return [0.82, 0.43];
  if (value >= 10) return [0.76, 0.53];
  return [0.50, 0.78];
}

/**
 * Builds the shared number and digit atlas in code.
 * Cells 0..99 show the numbers 1..100. Cell 100 is blank.
 * The glyph row holds digits and the symbols used by formatted big numbers.
 * Red stores the ink mask and green stores the ink plus its outline.
 */
export function createDiceAtlasTexture(): THREE.CanvasTexture {
  const cellSize = 128;
  const makeCanvas = () => {
    const c = document.createElement('canvas');
    c.width = cellSize * ATLAS_COLS;
    c.height = cellSize * ATLAS_ROWS;
    const context = c.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Could not create the dice atlas canvas.');
    context.fillStyle = '#000';
    context.fillRect(0, 0, c.width, c.height);
    return { c, context };
  };
  const inkLayer = makeCanvas();
  const outlineLayer = makeCanvas();

  const draw = (
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    label: string,
    face: boolean,
    outlined: boolean,
  ) => {
    if (!label) return;
    const base = 100;
    const font = '900 ' + base + 'px "Arial Black", Arial, "DejaVu Sans", sans-serif';
    ctx.save();
    ctx.beginPath();
    ctx.rect(x + 4, y + 4, cellSize - 8, cellSize - 8);
    ctx.clip();
    ctx.font = font;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#fff';
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const m = ctx.measureText(label);
    const left = -m.actualBoundingBoxLeft;
    const right = m.actualBoundingBoxRight;
    let top = -m.actualBoundingBoxAscent;
    let bottom = m.actualBoundingBoxDescent;
    const underline = face && (label === '6' || label === '9');
    const underlineTop = bottom + 12;
    if (underline) bottom = underlineTop + 11;

    const width = Math.max(1, right - left);
    const height = Math.max(1, bottom - top);
    let sx: number;
    let sy: number;
    let centerY = (top + bottom) / 2;

    if (face) {
      // Condense multi-digit numbers slightly so the digits can be taller.
      const condensation = label.length >= 3 ? 0.62 : label.length === 2 ? 0.78 : 1;
      const diagonal = Math.hypot(width * condensation, height);
      sy = (cellSize * 0.88 - 10) / diagonal;
      sx = sy * condensation;
    } else {
      const ref = ctx.measureText('0');
      top = -ref.actualBoundingBoxAscent;
      bottom = ref.actualBoundingBoxDescent;
      centerY = (top + bottom) / 2;
      sy = (cellSize * 0.78) / Math.max(1, bottom - top);
      sx = sy;
      if (width * sx > cellSize * 0.84) sx = (cellSize * 0.84) / width;
      else if (label !== '.' && label !== '1' && width * sx < cellSize * 0.72) {
        sx = Math.min((cellSize * 0.72) / width, sy * 1.18);
      }
    }

    ctx.translate(x + cellSize / 2, y + cellSize / 2);
    ctx.scale(sx, sy);
    ctx.translate(-(left + right) / 2, -centerY);
    if (outlined) {
      ctx.lineWidth = 8 / Math.max(sx, sy);
      ctx.strokeText(label, 0, 0);
      if (underline) {
        ctx.strokeRect(left + width * 0.2, underlineTop, width * 0.6, 11);
      }
    }
    ctx.fillText(label, 0, 0);
    if (underline) ctx.fillRect(left + width * 0.2, underlineTop, width * 0.6, 11);
    ctx.restore();
  };

  for (let value = 1; value <= 100; value++) {
    const { col, row } = cellOrigin(value - 1);
    draw(outlineLayer.context, col * cellSize, row * cellSize, String(value), true, true);
    draw(inkLayer.context, col * cellSize, row * cellSize, String(value), true, false);
  }

  const glyphs = ['', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.', 'e', '+', '-', ...SUFFIX_GLYPHS];
  for (let i = 1; i < glyphs.length; i++) {
    const col = i % ATLAS_COLS;
    const row = GLYPH_ROW + Math.floor(i / ATLAS_COLS);
    draw(outlineLayer.context, col * cellSize, row * cellSize, glyphs[i], false, true);
    draw(inkLayer.context, col * cellSize, row * cellSize, glyphs[i], false, false);
  }

  const canvas = inkLayer.c;
  const ink = inkLayer.context.getImageData(0, 0, canvas.width, canvas.height);
  const outline = outlineLayer.context.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < ink.data.length; i += 4) {
    ink.data[i + 1] = Math.max(ink.data[i], outline.data[i]);
    ink.data[i + 2] = 0;
    ink.data[i + 3] = 255;
  }
  inkLayer.context.putImageData(ink, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 4;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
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

export interface FaceLabelFrame {
  cx: number;
  cy: number;
  cz: number;
  ux: number;
  uy: number;
  uz: number;
  vx: number;
  vy: number;
  vz: number;
  inradius: number;
  size: number;
}

/** Finds the largest centered label square that stays inside one convex face. */
export function computeFaceLabelFrames(bucket: number): FaceLabelFrame[] {
  const shape = getDieShape(bucket);
  const countFaces = shape.faceValues.length;
  const groups: number[][] = Array.from({ length: countFaces }, () => []);
  for (let v = 0; v < shape.faceIndex.length; v++) {
    const f = shape.faceIndex[v];
    if (f < countFaces) groups[f].push(v);
  }
  const frames: FaceLabelFrame[] = [];
  for (let f = 0; f < countFaces; f++) {
    let nx = shape.faceNormals[f * 3];
    let ny = shape.faceNormals[f * 3 + 1];
    let nz = shape.faceNormals[f * 3 + 2];
    // The d4 reports results at its vertices; use the outward surface normal for printed text.
    if (nx * shape.faceCenters[f * 3] + ny * shape.faceCenters[f * 3 + 1] + nz * shape.faceCenters[f * 3 + 2] < 0) {
      nx = -nx; ny = -ny; nz = -nz;
    }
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

    let cx = shape.faceCenters[f * 3];
    let cy = shape.faceCenters[f * 3 + 1];
    let cz = shape.faceCenters[f * 3 + 2];
    const pts = groups[f].map((v) => {
      const dx = shape.positions[v * 3] - cx;
      const dy = shape.positions[v * 3 + 1] - cy;
      const dz = shape.positions[v * 3 + 2] - cz;
      return [dx * ux + dy * uy + dz * uz, dx * vx + dy * vy + dz * vz] as [number, number];
    });
    pts.sort((a, b) => Math.atan2(a[1], a[0]) - Math.atan2(b[1], b[0]));

    let lines: [number, number, number][] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const ex = b[0] - a[0];
      const ey = b[1] - a[1];
      const len = Math.hypot(ex, ey);
      if (len < 1e-7) continue;
      let ax = ey / len;
      let ay = -ex / len;
      let d = ax * a[0] + ay * a[1];
      if (d < 0) { ax = -ax; ay = -ay; d = -d; }
      lines.push([ax, ay, d]);
    }

    const clearance = (px: number, py: number) => {
      let r = Infinity;
      for (const [ax, ay, d] of lines) r = Math.min(r, d - ax * px - ay * py);
      return r;
    };
    let px = 0;
    let py = 0;
    let inradius = clearance(0, 0);
    if (!Number.isFinite(inradius) || inradius <= 0) {
      frames.push({ cx, cy, cz, ux, uy, uz, vx, vy, vz, inradius: 0.01, size: 0.01 });
      continue;
    }

    // Move toward the center of the largest inscribed circle on irregular faces.
    let stepSize = inradius * 0.25;
    for (let iteration = 0; iteration < 24 && stepSize > 1e-6; iteration++) {
      let bestX = px;
      let bestY = py;
      let best = inradius;
      for (let k = 0; k < 8; k++) {
        const angle = k * Math.PI / 4;
        const tx = px + Math.cos(angle) * stepSize;
        const ty = py + Math.sin(angle) * stepSize;
        const r = clearance(tx, ty);
        if (r > best + 1e-8) { best = r; bestX = tx; bestY = ty; }
      }
      if (best > inradius) { px = bestX; py = bestY; inradius = best; }
      else stepSize *= 0.5;
    }
    cx += ux * px + vx * py;
    cy += uy * px + vy * py;
    cz += uz * px + vz * py;
    lines = lines.map(([ax, ay, d]) => [ax, ay, d - ax * px - ay * py]);

    // The atlas keeps every number and its outline inside the face's inscribed circle.
    const size = inradius * 0.96;
    frames.push({ cx, cy, cz, ux, uy, uz, vx, vy, vz, inradius, size: Math.max(size, 1e-5) });
  }
  return frames;
}

const FRAME_TEX_W = 200;
const FRAME_TEX_H = 101;
let frameTexture: THREE.DataTexture | null = null;
const storedFrames = new Set<number>();

/** Local horizontal and vertical axes of each face, shared by live and baked dice. */
export function getFaceFrameTexture(): THREE.DataTexture {
  if (!frameTexture) {
    const data = new Uint8Array(FRAME_TEX_W * FRAME_TEX_H * 4).fill(128);
    frameTexture = new THREE.DataTexture(data, FRAME_TEX_W, FRAME_TEX_H, THREE.RGBAFormat, THREE.UnsignedByteType);
    frameTexture.colorSpace = THREE.NoColorSpace;
    frameTexture.minFilter = THREE.NearestFilter;
    frameTexture.magFilter = THREE.NearestFilter;
    frameTexture.generateMipmaps = false;
    frameTexture.flipY = false;
    frameTexture.needsUpdate = true;
  }
  return frameTexture;
}

function storeFaceFrames(bucket: number, frames: FaceLabelFrame[]): void {
  if (storedFrames.has(bucket)) return;
  const tex = getFaceFrameTexture();
  const data = tex.image.data as Uint8Array;
  const shape = getDieShape(bucket);
  const enc = (v: number) => Math.round((Math.max(-1, Math.min(1, v)) * 0.5 + 0.5) * 255);
  for (let f = 0; f < frames.length; f++) {
    const cell = Math.max(0, Math.min(99, shape.faceValues[f] - 1));
    const a = frames[f];
    const o = (bucket * FRAME_TEX_W + cell * 2) * 4;
    data[o] = enc(a.ux); data[o + 1] = enc(a.uy); data[o + 2] = enc(a.uz); data[o + 3] = 255;
    data[o + 4] = enc(a.vx); data[o + 5] = enc(a.vy); data[o + 6] = enc(a.vz); data[o + 7] = 255;
  }
  storedFrames.add(bucket);
  tex.needsUpdate = true;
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
  const frames = computeFaceLabelFrames(bucket);
  storeFaceFrames(bucket, frames);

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
    if (!numbered) {
      uvs[i * 2] = cell * FACE_UV_STRIDE + FACE_UV_STRIDE / 2;
      uvs[i * 2 + 1] = 0;
      continue;
    }
    const frame = frames[f];
    const dx = x - frame.cx;
    const dy = y - frame.cy;
    const dz = z - frame.cz;
    const su = (dx * frame.ux + dy * frame.uy + dz * frame.uz) / frame.size;
    const sv = (dx * frame.vx + dy * frame.vy + dz * frame.vz) / frame.size;
    // Pack the atlas cell and face-local coordinate together to stay within 16 vertex attributes.
    uvs[i * 2] = cell * FACE_UV_STRIDE + Math.max(-15.5, Math.min(15.5, su)) + FACE_UV_STRIDE / 2;
    uvs[i * 2 + 1] = sv;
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
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    writeSphereTarget(spherePos, sphereNrm, i, x, y, z, radius);
    uvs[i * 2] = BLANK_CELL * FACE_UV_STRIDE + FACE_UV_STRIDE / 2;
    uvs[i * 2 + 1] = 0;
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

interface TopFaceData {
  normals: ArrayLike<number>;
  values: ArrayLike<number>;
  byValue: Int16Array;
  thresholds: Float32Array;
}
const topFaceData: Array<TopFaceData | undefined> = new Array(101);

/** Returns the face value pointing upward, using the rolled value as a cheap first candidate. */
export function topFaceValue(
  bucket: number,
  q: ArrayLike<number>,
  offset: number,
  mantissa = 0,
  exponent = 0,
): number {
  if (bucket < 2 || bucket > 100) return 0;
  let data = topFaceData[bucket];
  if (!data) {
    const shape = getDieShape(bucket);
    const byValue = new Int16Array(101).fill(-1);
    const thresholds = new Float32Array(shape.faceValues.length);
    for (let f = 0; f < shape.faceValues.length; f++) {
      const value = shape.faceValues[f];
      if (value >= 1 && value <= 100) byValue[value] = f;
      let nearest = -1;
      for (let g = 0; g < shape.faceValues.length; g++) {
        if (g === f) continue;
        const d = shape.faceNormals[f * 3] * shape.faceNormals[g * 3]
          + shape.faceNormals[f * 3 + 1] * shape.faceNormals[g * 3 + 1]
          + shape.faceNormals[f * 3 + 2] * shape.faceNormals[g * 3 + 2];
        nearest = Math.max(nearest, d);
      }
      const angle = Math.acos(Math.max(-1, Math.min(1, nearest)));
      thresholds[f] = Math.cos(angle * 0.5) + 1e-5;
    }
    data = { normals: shape.faceNormals, values: shape.faceValues, byValue, thresholds };
    topFaceData[bucket] = data;
  }
  const qx = q[offset], qy = q[offset + 1], qz = q[offset + 2], qw = q[offset + 3];
  const inv = 1 / (qx * qx + qy * qy + qz * qz + qw * qw || 1);
  const lx = 2 * (qx * qy + qw * qz) * inv;
  const ly = (qw * qw + qy * qy - qx * qx - qz * qz) * inv;
  const lz = 2 * (qy * qz - qw * qx) * inv;
  const n = data.normals;

  const hint = exponent === 0 ? mantissa : exponent === 1 ? mantissa * 10 : exponent === 2 ? mantissa * 100 : 0;
  const rounded = Math.round(hint);
  if (rounded >= 1 && rounded <= 100) {
    const f = data.byValue[rounded];
    if (f >= 0 && n[f * 3] * lx + n[f * 3 + 1] * ly + n[f * 3 + 2] * lz >= data.thresholds[f]) {
      return rounded;
    }
  }

  let best = -Infinity;
  let bestFace = 0;
  for (let f = 0; f < data.values.length; f++) {
    const y = n[f * 3] * lx + n[f * 3 + 1] * ly + n[f * 3 + 2] * lz;
    if (y > best) { best = y; bestFace = f; }
  }
  return data.values[bestFace] ?? 1;
}
