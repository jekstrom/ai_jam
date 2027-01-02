import * as THREE from 'three';
import { getDieShape } from './nFaceGeometry.ts';
import type { HeroDieModel } from './heroDieModels.ts';

/**
 * Builds hero dice for face counts that have no Tripo GLB (every N from 4 to 100
 * except 4, 6, 8, 10, 12 and 20). The mesh is a light copy of the engine physics
 * hull for that N, with the same bevel as the six Tripo dice, and the texture is
 * painted once into a canvas atlas: body colour, the shared Tripo grain, worn
 * edges and engraved numerals that follow the engine's face-to-value mapping.
 */

type V3 = [number, number, number];

interface FaceInfo {
  n: V3;
  c: V3;
  right: V3;
  up: V3;
  v: V3[];
  extent: number;
  value: number;
}

const LIGHT: V3 = [239, 222, 190];
const DARK: V3 = [42, 29, 19];
const GOLD: V3 = [220, 181, 105];

interface Anchor { n: number; body: V3; ink: V3 }

/** Main dice keep their own colours; anchors above 20 continue the same palette. */
const ANCHORS: readonly Anchor[] = [
  { n: 4, body: [126, 35, 34], ink: LIGHT },
  { n: 6, body: [211, 190, 150], ink: DARK },
  { n: 8, body: [44, 119, 105], ink: LIGHT },
  { n: 10, body: [57, 55, 55], ink: GOLD },
  { n: 12, body: [105, 61, 119], ink: LIGHT },
  { n: 20, body: [190, 132, 59], ink: DARK },
  { n: 30, body: [38, 84, 112], ink: LIGHT },
  { n: 40, body: [150, 70, 44], ink: LIGHT },
  { n: 50, body: [62, 76, 124], ink: LIGHT },
  { n: 60, body: [96, 104, 46], ink: LIGHT },
  { n: 70, body: [120, 44, 66], ink: LIGHT },
  { n: 80, body: [84, 78, 72], ink: LIGHT },
  { n: 90, body: [70, 50, 104], ink: LIGHT },
  { n: 100, body: [30, 66, 58], ink: LIGHT },
];

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function relLum(c: V3): number {
  return 0.2126 * channel(c[0]) + 0.7152 * channel(c[1]) + 0.0722 * channel(c[2]);
}

function contrast(a: V3, b: V3): number {
  const la = relLum(a);
  const lb = relLum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function mix(a: V3, b: V3, t: number): V3 {
  return [a[0] * (1 - t) + b[0] * t, a[1] * (1 - t) + b[1] * t, a[2] * (1 - t) + b[2] * t];
}

/** Body and ink colours for a generated die, blended between the neighbouring anchors. */
export function heroDieStyle(n: number): { body: V3; ink: V3 } {
  for (let i = 0; i < ANCHORS.length - 1; i++) {
    const a = ANCHORS[i]!;
    const b = ANCHORS[i + 1]!;
    if (n < a.n || n > b.n) continue;
    if (n === a.n) return { body: [...a.body] as V3, ink: [...a.ink] as V3 };
    if (n === b.n) return { body: [...b.body] as V3, ink: [...b.ink] as V3 };
    const t = (n - a.n) / (b.n - a.n);
    let body = mix(a.body, b.body, t);
    let ink: V3 = t < 0.5 ? a.ink : b.ink;
    if (contrast(body, ink) < 4.0) {
      let best = ink;
      for (const c of [LIGHT, DARK, GOLD]) if (contrast(body, c) > contrast(body, best)) best = c;
      ink = best;
    }
    // A blend can land on a middle tone. Move the body away from the ink until the numeral reads.
    if (relLum(ink) > relLum(body)) {
      let k = 1;
      while (contrast([body[0] * k, body[1] * k, body[2] * k], ink) < 4.3 && k > 0.5) k -= 0.02;
      body = [body[0] * k, body[1] * k, body[2] * k];
    } else {
      let k = 0;
      const lift = (c: V3, f: number): V3 => [c[0] + (255 - c[0]) * f, c[1] + (255 - c[1]) * f, c[2] + (255 - c[2]) * f];
      while (contrast(lift(body, k), ink) < 4.3 && k < 0.5) k += 0.02;
      body = lift(body, k);
    }
    return { body, ink: [...ink] as V3 };
  }
  const last = ANCHORS[ANCHORS.length - 1]!;
  return { body: [...last.body] as V3, ink: [...last.ink] as V3 };
}

function unit(v: V3): V3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
function sub(a: V3, b: V3): V3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function dot(a: V3, b: V3): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function dist(a: V3, b: V3): number { return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }

/** Reads each face polygon of the engine hull, with a stable in-plane "up" toward its first corner. */
function faceInfos(n: number): FaceInfo[] {
  const s = getDieShape(n);
  const P = s.positions;
  const FI = s.faceIndex;
  const IDX = s.indices;
  const out: FaceInfo[] = [];
  const byFace: V3[][] = Array.from({ length: n }, () => []);
  for (let t = 0; t < IDX.length; t += 3) {
    const f = FI[IDX[t]!]!;
    if (f >= n) continue;
    for (let k = 0; k < 3; k++) {
      const vi = IDX[t + k]!;
      const q: V3 = [P[vi * 3]!, P[vi * 3 + 1]!, P[vi * 3 + 2]!];
      const list = byFace[f]!;
      if (!list.some((r) => dist(r, q) < 1e-5)) list.push(q);
    }
  }
  for (let f = 0; f < n; f++) {
    let pts = byFace[f]!;
    const nrm = unit([s.faceNormals[f * 3]!, s.faceNormals[f * 3 + 1]!, s.faceNormals[f * 3 + 2]!]);
    const c: V3 = [s.faceCenters[f * 3]!, s.faceCenters[f * 3 + 1]!, s.faceCenters[f * 3 + 2]!];
    const ref = sub(pts[0]!, c);
    const d = dot(ref, nrm);
    const up = unit([ref[0] - nrm[0] * d, ref[1] - nrm[1] * d, ref[2] - nrm[2] * d]);
    const right = unit(cross(up, nrm));
    pts = pts
      .map((p) => ({ p, a: Math.atan2(dot(sub(p, c), up), dot(sub(p, c), right)) }))
      .sort((x, y) => x.a - y.a)
      .map((x) => x.p);
    let extent = 0;
    for (const p of pts) extent = Math.max(extent, dist(p, c));
    extent *= 1.1;
    out.push({ n: nrm, c, right, up, v: pts, extent, value: s.faceValues[f] ?? f + 1 });
  }
  return out;
}

/** Tile coordinates (0..1, y down) of points on a face. */
function toTile(fi: FaceInfo, p: V3): [number, number] {
  const d = sub(p, fi.c);
  const x = dot(d, fi.right);
  const y = dot(d, fi.up);
  return [0.5 + (0.5 * x) / fi.extent, 0.5 - (0.5 * y) / fi.extent];
}

// ---------------------------------------------------------------------------
// Grain
// ---------------------------------------------------------------------------

let grainPromise: Promise<HTMLCanvasElement> | null = null;
let grainImage: HTMLCanvasElement | null = null;

function grainUrl(): string {
  const base = import.meta.env.BASE_URL || './';
  return (base.endsWith('/') ? base : base + '/') + 'assets/models/hero_grain.jpg';
}

function fallbackGrain(): HTMLCanvasElement {
  // Procedural stand-in if the shared grain image cannot be loaded.
  const w = 128;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = w;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(w, w);
  let seed = 12345;
  for (let i = 0; i < w * w; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const v = 128 + (seed / 4294967296 - 0.5) * 20;
    img.data[i * 4] = v;
    img.data[i * 4 + 1] = v;
    img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

export function loadHeroGrain(): Promise<HTMLCanvasElement> {
  if (grainPromise) return grainPromise;
  grainPromise = (async () => {
    try {
      const res = await fetch(grainUrl());
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const bmp = await createImageBitmap(await res.blob());
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      c.getContext('2d')!.drawImage(bmp, 0, 0);
      bmp.close();
      grainImage = c;
    } catch {
      grainImage = fallbackGrain();
    }
    return grainImage;
  })();
  return grainPromise;
}

// ---------------------------------------------------------------------------
// Atlas
// ---------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FONT = 'bold 160px "Liberation Serif", "Times New Roman", Times, serif';

function rgb(c: V3, alpha = 1): string {
  return 'rgba(' + Math.round(c[0]) + ',' + Math.round(c[1]) + ',' + Math.round(c[2]) + ',' + alpha + ')';
}

interface Glyph { canvas: HTMLCanvasElement; w: number; h: number }

/** Renders one numeral once, cropped to its ink, for reuse on every face of the die. */
function makeGlyph(value: number): Glyph {
  const text = String(value);
  const S = 260;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.font = FONT;
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, S / 2, S / 2 - 10);
  const data = ctx.getImageData(0, 0, S, S).data;
  let minX = S, minY = S, maxX = -1, maxY = -1;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      if (data[(y * S + x) * 4 + 3]! > 16) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX) return { canvas: c, w: 1, h: 1 };
  const w = maxX - minX + 1;
  let h = maxY - minY + 1;
  const underline = value === 6 || value === 9 || value === 66 || value === 99;
  const extra = underline ? Math.round(h * 0.22) : 0;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h + extra;
  const octx = out.getContext('2d')!;
  octx.drawImage(c, minX, minY, w, h, 0, 0, w, h);
  if (underline) {
    octx.fillStyle = '#fff';
    octx.fillRect(w * 0.08, h + h * 0.12, w * 0.84, Math.max(1, h * 0.07));
  }
  h += extra;
  return { canvas: out, w, h };
}

function tinted(glyph: Glyph, color: V3): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = glyph.w;
  c.height = glyph.h;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(glyph.canvas, 0, 0);
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = rgb(color);
  ctx.fillRect(0, 0, c.width, c.height);
  return c;
}

function yieldFrame(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function paintAtlas(n: number, faces: FaceInfo[], grain: HTMLCanvasElement): Promise<HTMLCanvasElement> {
  const size = n <= 20 ? 1024 : n <= 48 ? 768 : 512;
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const { body, ink } = heroDieStyle(n);
  const rand = mulberry32(100 + n);
  const glyphs = new Map<number, { ink: HTMLCanvasElement; dark: HTMLCanvasElement; light: HTMLCanvasElement; w: number; h: number }>();
  const tile = document.createElement('canvas');
  const tctx = tile.getContext('2d')!;

  for (let i = 0; i < n; i++) {
    const fi = faces[i]!;
    const cx = i % cols;
    const cy = Math.floor(i / cols);
    const x0 = Math.round((cx * size) / cols);
    const x1 = Math.round(((cx + 1) * size) / cols);
    const y0 = Math.round((cy * size) / rows);
    const y1 = Math.round(((cy + 1) * size) / rows);
    const T = Math.max(x1 - x0, y1 - y0);
    tile.width = T;
    tile.height = T;

    const poly = fi.v.map((p) => {
      const q = toTile(fi, p);
      return [q[0] * T, q[1] * T] as [number, number];
    });
    let inr = Infinity;
    for (let j = 0; j < poly.length; j++) {
      const a = poly[j]!;
      const b = poly[(j + 1) % poly.length]!;
      const e: [number, number] = [b[0] - a[0], b[1] - a[1]];
      const d = Math.abs(e[0] * (a[1] - T / 2) - e[1] * (a[0] - T / 2)) / Math.max(Math.hypot(e[0], e[1]), 1e-8);
      inr = Math.min(inr, d);
    }

    // Body colour.
    tctx.globalCompositeOperation = 'source-over';
    tctx.globalAlpha = 1;
    tctx.fillStyle = rgb(body);
    tctx.fillRect(0, 0, T, T);

    // Tripo grain as a soft overlay, sampled from a random offset in the shared tile.
    const gw = grain.width;
    const gh = grain.height;
    const scale = (T / gw) * 1.1;
    const ox = rand() * gw;
    const oy = rand() * gh;
    tctx.save();
    tctx.globalCompositeOperation = 'overlay';
    tctx.globalAlpha = 0.55;
    for (let yy = -gh; yy < T / scale + gh; yy += gh) {
      for (let xx = -gw; xx < T / scale + gw; xx += gw) {
        tctx.drawImage(grain, (xx - ox) * scale, (yy - oy) * scale, gw * scale, gh * scale);
      }
    }
    tctx.restore();

    // Worn, lighter edges: strokes clipped to the face polygon, fading inward.
    tctx.save();
    tctx.beginPath();
    poly.forEach((p, j) => (j === 0 ? tctx.moveTo(p[0], p[1]) : tctx.lineTo(p[0], p[1])));
    tctx.closePath();
    tctx.clip();
    const wearColor: V3 = [body[0] * 0.65 + 150 * 0.35, body[1] * 0.65 + 135 * 0.35, body[2] * 0.65 + 112 * 0.35];
    for (let k = 6; k >= 1; k--) {
      tctx.strokeStyle = rgb(wearColor, 0.035);
      tctx.lineWidth = T * 0.035 * k * 0.9;
      tctx.stroke();
    }
    tctx.restore();

    // One fine crack from an edge toward the middle.
    {
      const j = Math.floor(rand() * poly.length);
      const a = poly[j]!;
      const b = poly[(j + 1) % poly.length]!;
      const t0 = 0.25 + rand() * 0.5;
      let px = a[0] + (b[0] - a[0]) * t0;
      let py = a[1] + (b[1] - a[1]) * t0;
      tctx.strokeStyle = 'rgba(0,0,0,0.28)';
      tctx.lineWidth = Math.max(1, T / 230);
      tctx.beginPath();
      tctx.moveTo(px, py);
      for (let s = 0; s < 5; s++) {
        let dx = T / 2 - px;
        let dy = T / 2 - py;
        const l = Math.hypot(dx, dy) || 1;
        dx /= l;
        dy /= l;
        const step = T * (0.018 + rand() * 0.035);
        const side = T * (rand() - 0.5) * 0.036;
        px += dx * step - dy * side;
        py += dy * step + dx * side;
        tctx.lineTo(px, py);
      }
      tctx.stroke();
    }

    // Numeral, scaled to the face, with a carved shadow and lip.
    let g = glyphs.get(fi.value);
    if (!g) {
      const glyph = makeGlyph(fi.value);
      const dark: V3 = [body[0] * 0.45, body[1] * 0.45, body[2] * 0.45];
      const light: V3 = [Math.min(255, body[0] + 65), Math.min(255, body[1] + 65), Math.min(255, body[2] + 65)];
      g = { ink: tinted(glyph, ink), dark: tinted(glyph, dark), light: tinted(glyph, light), w: glyph.w, h: glyph.h };
      glyphs.set(fi.value, g);
    }
    const digits = String(fi.value).length;
    let h = inr * (digits === 1 ? 0.95 : digits === 2 ? 0.84 : 0.72);
    const floor = T * 0.2;
    if (h < floor) h = Math.min(floor, inr * 1.05);
    const maxW = inr * (digits === 1 ? 1.25 : 1.6);
    const ratio = Math.min(h / g.h, maxW / g.w);
    const dw = g.w * ratio;
    const dh = g.h * ratio;
    const sh = Math.max(1, Math.round(T / 180));
    const dx = T / 2 - dw / 2;
    const dy = T / 2 - dh / 2;
    tctx.globalAlpha = 0.55;
    tctx.drawImage(g.dark, dx - sh, dy - sh, dw, dh);
    tctx.globalAlpha = 0.22;
    tctx.drawImage(g.light, dx + sh, dy + sh, dw, dh);
    tctx.globalAlpha = 0.94;
    tctx.drawImage(g.ink, dx, dy, dw, dh);
    tctx.globalAlpha = 1;

    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(tile, 0, 0, T, T, x0, y0, x1 - x0, y1 - y0);
    // Hand the frame back between faces so building a die never stalls one frame for long.
    if ((i & 7) === 7) await yieldFrame();
  }
  return canvas;
}

// ---------------------------------------------------------------------------
// Mesh
// ---------------------------------------------------------------------------

function buildGeometry(n: number, faces: FaceInfo[]): THREE.BufferGeometry {
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const pos: number[] = [];
  const nrm: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const push = (p: V3, nn: V3, fi: number, i: number): number => {
    pos.push(p[0], p[1], p[2]);
    nrm.push(nn[0], nn[1], nn[2]);
    const q = toTile(faces[i]!, p);
    const u = Math.min(0.995, Math.max(0.005, q[0]));
    const v = Math.min(0.995, Math.max(0.005, q[1]));
    uv.push(((fi % cols) + u) / cols, (Math.floor(fi / cols) + v) / rows);
    return pos.length / 3 - 1;
  };
  for (let i = 0; i < n; i++) {
    const fi = faces[i]!;
    const v = fi.v;
    const k = v.length;
    const cIdx = push(fi.c, fi.n, i, i);
    const inner: number[] = [];
    const outer: number[] = [];
    for (const q of v) {
      const p: V3 = [fi.c[0] + (q[0] - fi.c[0]) * 0.91, fi.c[1] + (q[1] - fi.c[1]) * 0.91, fi.c[2] + (q[2] - fi.c[2]) * 0.91];
      inner.push(push(p, fi.n, i, i));
    }
    for (const q of v) {
      const near: V3 = [0, 0, 0];
      for (const f of faces) {
        if (f.v.some((r) => dist(r, q) < 1e-4)) {
          near[0] += f.n[0];
          near[1] += f.n[1];
          near[2] += f.n[2];
        }
      }
      const s = unit(near);
      outer.push(push(q, unit([0.45 * fi.n[0] + 0.55 * s[0], 0.45 * fi.n[1] + 0.55 * s[1], 0.45 * fi.n[2] + 0.55 * s[2]]), i, i));
    }
    for (let j = 0; j < k; j++) {
      const a = inner[j]!;
      const b = inner[(j + 1) % k]!;
      const oa = outer[j]!;
      const ob = outer[(j + 1) % k]!;
      idx.push(cIdx, a, b, a, oa, ob, a, ob, b);
    }
  }
  // Make sure triangles face outward.
  for (let t = 0; t < idx.length; t += 3) {
    const ia = idx[t]! * 3, ib = idx[t + 1]! * 3, ic = idx[t + 2]! * 3;
    const a: V3 = [pos[ia]!, pos[ia + 1]!, pos[ia + 2]!];
    const b: V3 = [pos[ib]!, pos[ib + 1]!, pos[ib + 2]!];
    const c: V3 = [pos[ic]!, pos[ic + 1]!, pos[ic + 2]!];
    const fn = cross(sub(b, a), sub(c, a));
    const mid: V3 = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    if (dot(fn, mid) < 0) {
      const tmp = idx[t + 1]!;
      idx[t + 1] = idx[t + 2]!;
      idx[t + 2] = tmp;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(pos.length / 3 < 65536 ? new THREE.Uint16BufferAttribute(idx, 1) : new THREE.Uint32BufferAttribute(idx, 1));
  const sphere = new Float32Array(pos.length);
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i]!, y = pos[i + 1]!, z = pos[i + 2]!;
    const len = Math.hypot(x, y, z) || 1;
    sphere[i] = (x / len) * 0.52;
    sphere[i + 1] = (y / len) * 0.52;
    sphere[i + 2] = (z / len) * 0.52;
  }
  g.setAttribute('aSpherePos', new THREE.BufferAttribute(sphere, 3));
  return g;
}

/** Builds the shared hero model for one generated face count. */
export async function buildHeroDieModel(n: number): Promise<HeroDieModel> {
  const grain = await loadHeroGrain();
  await yieldFrame();
  const faces = faceInfos(n);
  const geometry = buildGeometry(n, faces);
  const canvas = await paintAtlas(n, faces, grain);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.flipY = false;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return { faces: n, geometry, texture };
}
