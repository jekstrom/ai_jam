import type { BackgroundMode, DitherMode, SpriteAtlas, StylePreset } from '../../src/assets/schemas.ts';
import type { AssetId } from '../../src/content/ids.ts';
import { createBlankImage, type RgbaImage } from './png.ts';

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export function parseHexColor(hex: string): Rgb {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new Error(`Invalid hex color "${hex}"`);
  }
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

export function toHexColor(r: number, g: number, b: number): string {
  const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`.toUpperCase();
}

export function colorDistance(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

export function inferKeyColor(mode: BackgroundMode, explicitHex?: string): Rgb | null {
  if (explicitHex) return parseHexColor(explicitHex);
  switch (mode) {
    case 'chroma_magenta':
      return { r: 255, g: 0, b: 255 };
    case 'chroma_green':
      return { r: 0, g: 255, b: 0 };
    case 'solid_white':
      return { r: 255, g: 255, b: 255 };
    case 'solid_black':
      return { r: 0, g: 0, b: 0 };
    case 'transparent':
    case 'opaque':
      return null;
  }
}

export function cloneImage(img: RgbaImage): RgbaImage {
  return {
    width: img.width,
    height: img.height,
    data: new Uint8Array(img.data),
  };
}

export interface RemoveBgOptions {
  mode: 'none' | 'chroma' | 'edge_flood';
  keyColor?: Rgb;
  tolerance: number;
}

export function removeBackground(img: RgbaImage, opts: RemoveBgOptions): RgbaImage {
  if (opts.mode === 'none') return cloneImage(img);
  const out = cloneImage(img);
  const { width, height, data } = out;
  const key: Rgb = opts.keyColor ?? { r: data[0] ?? 0, g: data[1] ?? 0, b: data[2] ?? 0 };
  const tol = opts.tolerance;

  if (opts.mode === 'chroma') {
    for (let i = 0; i < width * height; i++) {
      const idx = i * 4;
      if (data[idx + 3] === 0) continue;
      if (colorDistance(data[idx], data[idx + 1], data[idx + 2], key.r, key.g, key.b) <= tol) {
        data[idx] = 0;
        data[idx + 1] = 0;
        data[idx + 2] = 0;
        data[idx + 3] = 0;
      }
    }
    return out;
  }

  // edge_flood: BFS from border pixels matching key color
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;

  const tryEnqueue = (x: number, y: number): void => {
    const p = y * width + x;
    if (visited[p] !== 0) return;
    const idx = p * 4;
    if (
      data[idx + 3] === 0 ||
      colorDistance(data[idx], data[idx + 1], data[idx + 2], key.r, key.g, key.b) <= tol
    ) {
      visited[p] = 1;
      queue[tail++] = p;
    }
  };

  for (let x = 0; x < width; x++) {
    tryEnqueue(x, 0);
    if (height > 1) tryEnqueue(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    tryEnqueue(0, y);
    if (width > 1) tryEnqueue(width - 1, y);
  }

  while (head < tail) {
    const p = queue[head++];
    const idx = p * 4;
    data[idx] = 0;
    data[idx + 1] = 0;
    data[idx + 2] = 0;
    data[idx + 3] = 0;

    const x = p % width;
    const y = (p - x) / width;
    if (x > 0) tryEnqueue(x - 1, y);
    if (x + 1 < width) tryEnqueue(x + 1, y);
    if (y > 0) tryEnqueue(x, y - 1);
    if (y + 1 < height) tryEnqueue(x, y + 1);
  }

  return out;
}

export interface ResizeOptions {
  width: number;
  height: number;
  trim: boolean;
  padMode: 'center' | 'bottom_center' | 'top_left';
  snapToGrid?: number;
  filter?: 'nearest' | 'bilinear' | 'lanczos';
}

export function trimImage(img: RgbaImage): RgbaImage {
  const { width, height, data } = img;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 0) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return cloneImage(img);
  }

  const nw = maxX - minX + 1;
  const nh = maxY - minY + 1;
  const out = createBlankImage(nw, nh);
  for (let y = 0; y < nh; y++) {
    const srcStart = ((minY + y) * width + minX) * 4;
    const dstStart = y * nw * 4;
    out.data.set(data.subarray(srcStart, srcStart + nw * 4), dstStart);
  }
  return out;
}

function lanczosKernel(x: number, a: number): number {
  const ax = Math.abs(x);
  if (ax < 1e-8) return 1;
  if (ax >= a) return 0;
  const pix = Math.PI * ax;
  return (Math.sin(pix) / pix) * (Math.sin(pix / a) / (pix / a));
}

function resamplePremultiplied1D(
  src: Float64Array,
  srcLen: number,
  dstLen: number,
  stride: number,
  outerCount: number,
  dst: Float64Array,
  dstStride: number,
  horizontal: boolean,
  filter: 'bilinear' | 'lanczos',
): void {
  const radius = filter === 'lanczos' ? 3 : 1;
  const scale = srcLen / dstLen;
  const support = scale > 1 ? radius * scale : radius;
  const invScale = scale > 1 ? 1 / scale : 1;

  for (let d = 0; d < dstLen; d++) {
    const center = (d + 0.5) * scale - 0.5;
    const left = Math.max(0, Math.floor(center - support));
    const right = Math.min(srcLen - 1, Math.ceil(center + support));
    const weights: number[] = [];
    let wSum = 0;
    for (let s = left; s <= right; s++) {
      const dist = (s - center) * invScale;
      const w =
        filter === 'lanczos'
          ? lanczosKernel(dist, 3)
          : Math.max(0, 1 - Math.abs(dist));
      weights.push(w);
      wSum += w;
    }
    const norm = wSum > 0 ? 1 / wSum : 0;

    for (let o = 0; o < outerCount; o++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let s = left, wi = 0; s <= right; s++, wi++) {
        const w = weights[wi] * norm;
        if (w === 0) continue;
        const sOff = horizontal ? (o * stride + s) * 4 : (s * stride + o) * 4;
        r += src[sOff] * w;
        g += src[sOff + 1] * w;
        b += src[sOff + 2] * w;
        a += src[sOff + 3] * w;
      }
      const dOff = horizontal ? (o * dstStride + d) * 4 : (d * dstStride + o) * 4;
      dst[dOff] = r;
      dst[dOff + 1] = g;
      dst[dOff + 2] = b;
      dst[dOff + 3] = a;
    }
  }
}

export function resizeImage(img: RgbaImage, opts: ResizeOptions): RgbaImage {
  const src = opts.trim ? trimImage(img) : img;
  let targetW = opts.width;
  let targetH = opts.height;
  if (opts.snapToGrid && opts.snapToGrid > 0) {
    targetW = Math.max(opts.snapToGrid, Math.ceil(targetW / opts.snapToGrid) * opts.snapToGrid);
    targetH = Math.max(opts.snapToGrid, Math.ceil(targetH / opts.snapToGrid) * opts.snapToGrid);
  }

  const scale = Math.min(targetW / src.width, targetH / src.height);
  const scaledW = Math.max(1, Math.min(targetW, Math.round(src.width * scale)));
  const scaledH = Math.max(1, Math.min(targetH, Math.round(src.height * scale)));

  let offsetX = 0;
  let offsetY = 0;
  if (opts.padMode === 'center') {
    offsetX = Math.floor((targetW - scaledW) / 2);
    offsetY = Math.floor((targetH - scaledH) / 2);
  } else if (opts.padMode === 'bottom_center') {
    offsetX = Math.floor((targetW - scaledW) / 2);
    offsetY = targetH - scaledH;
  }

  const filter = opts.filter ?? 'nearest';
  const out = createBlankImage(targetW, targetH);

  if (filter === 'nearest') {
    for (let dy = 0; dy < scaledH; dy++) {
      const sy = Math.min(src.height - 1, Math.floor((dy * src.height) / scaledH));
      for (let dx = 0; dx < scaledW; dx++) {
        const sx = Math.min(src.width - 1, Math.floor((dx * src.width) / scaledW));
        const sIdx = (sy * src.width + sx) * 4;
        const dIdx = ((offsetY + dy) * targetW + (offsetX + dx)) * 4;
        out.data[dIdx] = src.data[sIdx];
        out.data[dIdx + 1] = src.data[sIdx + 1];
        out.data[dIdx + 2] = src.data[sIdx + 2];
        out.data[dIdx + 3] = src.data[sIdx + 3];
      }
    }
    return out;
  }

  const premul = new Float64Array(src.width * src.height * 4);
  for (let i = 0; i < src.width * src.height; i++) {
    const idx = i * 4;
    const a = src.data[idx + 3] / 255;
    premul[idx] = src.data[idx] * a;
    premul[idx + 1] = src.data[idx + 1] * a;
    premul[idx + 2] = src.data[idx + 2] * a;
    premul[idx + 3] = src.data[idx + 3];
  }

  const horiz = new Float64Array(scaledW * src.height * 4);
  resamplePremultiplied1D(premul, src.width, scaledW, src.width, src.height, horiz, scaledW, true, filter);

  const vert = new Float64Array(scaledW * scaledH * 4);
  resamplePremultiplied1D(horiz, src.height, scaledH, scaledW, scaledW, vert, scaledW, false, filter);

  for (let dy = 0; dy < scaledH; dy++) {
    for (let dx = 0; dx < scaledW; dx++) {
      const vIdx = (dy * scaledW + dx) * 4;
      const dIdx = ((offsetY + dy) * targetW + (offsetX + dx)) * 4;
      const alpha = Math.max(0, Math.min(255, Math.round(vert[vIdx + 3])));
      if (alpha === 0) {
        out.data[dIdx] = 0;
        out.data[dIdx + 1] = 0;
        out.data[dIdx + 2] = 0;
        out.data[dIdx + 3] = 0;
      } else {
        const invA = 255 / vert[vIdx + 3];
        out.data[dIdx] = Math.max(0, Math.min(255, Math.round(vert[vIdx] * invA)));
        out.data[dIdx + 1] = Math.max(0, Math.min(255, Math.round(vert[vIdx + 1] * invA)));
        out.data[dIdx + 2] = Math.max(0, Math.min(255, Math.round(vert[vIdx + 2] * invA)));
        out.data[dIdx + 3] = alpha;
      }
    }
  }
  return out;
}

export function resizeNearest(img: RgbaImage, opts: ResizeOptions): RgbaImage {
  return resizeImage(img, { ...opts, filter: 'nearest' });
}

const BAYER_2X2 = [
  [0, 2],
  [3, 1],
];

const BAYER_4X4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

function findNearestPaletteColor(r: number, g: number, b: number, palette: readonly Rgb[]): Rgb {
  let best = palette[0];
  let bestDist = Infinity;
  for (let i = 0; i < palette.length; i++) {
    const c = palette[i];
    const dr = r - c.r;
    const dg = g - c.g;
    const db = b - c.b;
    const dist = dr * dr + dg * dg + db * db;
    if (dist < bestDist) {
      bestDist = dist;
      best = c;
    }
  }
  return best;
}

export function quantizePalette(
  img: RgbaImage,
  paletteHex: readonly string[],
  dither: DitherMode = 'none',
): RgbaImage {
  if (paletteHex.length === 0) {
    throw new Error('Palette must contain at least one color');
  }
  const palette = paletteHex.map(parseHexColor);
  const { width, height } = img;
  const out = cloneImage(img);

  if (dither === 'floyd_steinberg') {
    const buf = new Float32Array(width * height * 3);
    for (let i = 0; i < width * height; i++) {
      buf[i * 3] = out.data[i * 4];
      buf[i * 3 + 1] = out.data[i * 4 + 1];
      buf[i * 3 + 2] = out.data[i * 4 + 2];
    }

    const addErr = (x: number, y: number, er: number, eg: number, eb: number, weight: number): void => {
      if (x < 0 || x >= width || y < 0 || y >= height) return;
      const p = y * width + x;
      if (out.data[p * 4 + 3] < 128) return;
      buf[p * 3] += er * weight;
      buf[p * 3 + 1] += eg * weight;
      buf[p * 3 + 2] += eb * weight;
    };

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = y * width + x;
        const idx = p * 4;
        if (out.data[idx + 3] < 128) {
          out.data[idx] = 0;
          out.data[idx + 1] = 0;
          out.data[idx + 2] = 0;
          out.data[idx + 3] = 0;
          continue;
        }
        const r = Math.max(0, Math.min(255, buf[p * 3]));
        const g = Math.max(0, Math.min(255, buf[p * 3 + 1]));
        const b = Math.max(0, Math.min(255, buf[p * 3 + 2]));
        const c = findNearestPaletteColor(r, g, b, palette);
        out.data[idx] = c.r;
        out.data[idx + 1] = c.g;
        out.data[idx + 2] = c.b;
        out.data[idx + 3] = 255;

        const er = r - c.r;
        const eg = g - c.g;
        const eb = b - c.b;
        addErr(x + 1, y, er, eg, eb, 7 / 16);
        addErr(x - 1, y + 1, er, eg, eb, 3 / 16);
        addErr(x, y + 1, er, eg, eb, 5 / 16);
        addErr(x + 1, y + 1, er, eg, eb, 1 / 16);
      }
    }
    return out;
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      if (out.data[idx + 3] < 128) {
        out.data[idx] = 0;
        out.data[idx + 1] = 0;
        out.data[idx + 2] = 0;
        out.data[idx + 3] = 0;
        continue;
      }
      let bias = 0;
      if (dither === 'bayer2x2') {
        bias = (BAYER_2X2[y & 1][x & 1] / 4 - 0.375) * 48;
      } else if (dither === 'bayer4x4') {
        bias = (BAYER_4X4[y & 3][x & 3] / 16 - 0.46875) * 48;
      }
      const r = Math.max(0, Math.min(255, out.data[idx] + bias));
      const g = Math.max(0, Math.min(255, out.data[idx + 1] + bias));
      const b = Math.max(0, Math.min(255, out.data[idx + 2] + bias));
      const c = findNearestPaletteColor(r, g, b, palette);
      out.data[idx] = c.r;
      out.data[idx + 1] = c.g;
      out.data[idx + 2] = c.b;
      out.data[idx + 3] = 255;
    }
  }
  return out;
}

export function applyOutline(img: RgbaImage, colorHex: string, thickness = 1): RgbaImage {
  const color = parseHexColor(colorHex);
  const { width, height } = img;
  let current = cloneImage(img);

  for (let step = 0; step < thickness; step++) {
    const next = cloneImage(current);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        if (current.data[idx + 3] > 0) continue;
        const hasOpaqueNeighbor =
          (x > 0 && current.data[(y * width + (x - 1)) * 4 + 3] > 0) ||
          (x + 1 < width && current.data[(y * width + (x + 1)) * 4 + 3] > 0) ||
          (y > 0 && current.data[((y - 1) * width + x) * 4 + 3] > 0) ||
          (y + 1 < height && current.data[((y + 1) * width + x) * 4 + 3] > 0);
        if (hasOpaqueNeighbor) {
          next.data[idx] = color.r;
          next.data[idx + 1] = color.g;
          next.data[idx + 2] = color.b;
          next.data[idx + 3] = 255;
        }
      }
    }
    current = next;
  }

  return current;
}

export interface LayerRegionSpec {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  maskColor?: string;
  maskTolerance?: number;
}

export function extractLayerRegion(
  img: RgbaImage,
  region: LayerRegionSpec,
): { image: RgbaImage; nonTransparentPixels: number } {
  const out = createBlankImage(region.width, region.height);
  const maskRgb = region.maskColor ? parseHexColor(region.maskColor) : null;
  const tol = region.maskTolerance ?? 16;
  let nonTransparentPixels = 0;

  for (let dy = 0; dy < region.height; dy++) {
    const sy = region.y + dy;
    if (sy < 0 || sy >= img.height) continue;
    for (let dx = 0; dx < region.width; dx++) {
      const sx = region.x + dx;
      if (sx < 0 || sx >= img.width) continue;
      const sIdx = (sy * img.width + sx) * 4;
      const a = img.data[sIdx + 3];
      if (a === 0) continue;
      if (maskRgb) {
        const dist = colorDistance(
          img.data[sIdx],
          img.data[sIdx + 1],
          img.data[sIdx + 2],
          maskRgb.r,
          maskRgb.g,
          maskRgb.b,
        );
        if (dist > tol) continue;
      }
      const dIdx = (dy * region.width + dx) * 4;
      out.data[dIdx] = img.data[sIdx];
      out.data[dIdx + 1] = img.data[sIdx + 1];
      out.data[dIdx + 2] = img.data[sIdx + 2];
      out.data[dIdx + 3] = a;
      nonTransparentPixels++;
    }
  }

  return { image: out, nonTransparentPixels };
}

export interface AtlasInputItem {
  name: string;
  image: RgbaImage;
  pivotX: number;
  pivotY: number;
  part?: string;
}

function nextPowerOfTwo(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

export function packSpriteAtlas(options: {
  atlasId: AssetId;
  imageRelPath: string;
  items: readonly AtlasInputItem[];
  padding: number;
  maxWidth: number;
  powerOfTwo: boolean;
}): { image: RgbaImage; atlas: SpriteAtlas } {
  // Deterministic sort: tallest first, then name ascending
  const sorted = [...options.items].sort((a, b) => {
    if (b.image.height !== a.image.height) return b.image.height - a.image.height;
    return a.name.localeCompare(b.name);
  });

  const pad = options.padding;
  let curX = pad;
  let curY = pad;
  let shelfH = 0;
  let usedW = pad;
  let usedH = pad;

  const placements: Array<{
    item: AtlasInputItem;
    x: number;
    y: number;
  }> = [];

  for (const item of sorted) {
    const w = item.image.width;
    const h = item.image.height;
    if (w + pad * 2 > options.maxWidth) {
      throw new Error(
        `Sprite "${item.name}" width (${w}) exceeds maxWidth (${options.maxWidth}) with padding ${pad}`,
      );
    }
    if (curX + w + pad > options.maxWidth) {
      curX = pad;
      curY += shelfH + pad;
      shelfH = 0;
    }
    placements.push({ item, x: curX, y: curY });
    curX += w + pad;
    if (h > shelfH) shelfH = h;
    if (curX > usedW) usedW = curX;
    if (curY + h + pad > usedH) usedH = curY + h + pad;
  }

  const finalW = options.powerOfTwo ? nextPowerOfTwo(Math.max(1, usedW)) : Math.max(1, usedW);
  const finalH = options.powerOfTwo ? nextPowerOfTwo(Math.max(1, usedH)) : Math.max(1, usedH);
  const atlasImg = createBlankImage(finalW, finalH);
  const frames: SpriteAtlas['frames'] = {};

  for (const { item, x, y } of placements) {
    const { width: w, height: h, data: src } = item.image;
    for (let sy = 0; sy < h; sy++) {
      const srcStart = sy * w * 4;
      const dstStart = ((y + sy) * finalW + x) * 4;
      atlasImg.data.set(src.subarray(srcStart, srcStart + w * 4), dstStart);
    }
    frames[item.name] = {
      x,
      y,
      w,
      h,
      pivotX: item.pivotX,
      pivotY: item.pivotY,
      ...(item.part ? { part: item.part } : {}),
    };
  }

  const atlas: SpriteAtlas = {
    schemaVersion: 1,
    id: options.atlasId,
    image: options.imageRelPath,
    width: finalW,
    height: finalH,
    padding: pad,
    frames,
  };

  return { image: atlasImg, atlas };
}

export interface ConsistencyCheckResult {
  width: number;
  height: number;
  opaquePixels: number;
  transparentPixels: number;
  paletteCompliancePct: number;
  offPalettePixels: number;
  sampleOffPaletteColors: string[];
  gridAligned: boolean;
  matchesTargetResolution: boolean | null;
  hasTransparentBackground: boolean;
  passed: boolean;
  issues: string[];
}

export function checkImageConsistency(
  img: RgbaImage,
  preset: StylePreset,
  options?: {
    assetClass?: keyof StylePreset['targetResolutions'];
    minPaletteCompliance?: number;
    requireTransparentBg?: boolean;
    requireExactSize?: boolean;
  },
): ConsistencyCheckResult {
  const paletteMode = preset.paletteMode ?? 'indexed';
  const painterlyTol = preset.painterlyTolerance ?? 85;
  const painterlyTolSq = painterlyTol * painterlyTol;
  const paletteSet = new Set(preset.palette.map((c) => c.toUpperCase()));
  const paletteRgb = preset.palette.map((c) => parseHexColor(c));
  const { width, height, data } = img;
  let opaquePixels = 0;
  let transparentPixels = 0;
  let compliantPixels = 0;
  let offPalettePixels = 0;
  const offColors = new Set<string>();

  for (let i = 0; i < width * height; i++) {
    const idx = i * 4;
    const alpha = data[idx + 3];
    if (alpha === 0) {
      transparentPixels++;
      continue;
    }
    if (paletteMode === 'painterly' && alpha < 32) {
      transparentPixels++;
      continue;
    }
    opaquePixels++;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    if (paletteMode === 'painterly') {
      let minDistSq = Infinity;
      for (const swatch of paletteRgb) {
        const dr = r - swatch.r;
        const dg = g - swatch.g;
        const db = b - swatch.b;
        const dSq = dr * dr + dg * dg + db * db;
        if (dSq < minDistSq) minDistSq = dSq;
      }
      if (minDistSq <= painterlyTolSq) {
        compliantPixels++;
      } else {
        offPalettePixels++;
        if (offColors.size < 8) offColors.add(toHexColor(r, g, b));
      }
    } else {
      const hex = toHexColor(r, g, b);
      if (paletteSet.has(hex)) {
        compliantPixels++;
      } else {
        offPalettePixels++;
        if (offColors.size < 8) offColors.add(hex);
      }
    }
  }

  const paletteCompliancePct =
    opaquePixels === 0 ? 100 : Math.round((compliantPixels / opaquePixels) * 10000) / 100;

  // Check if border pixels include transparency
  let borderTransparent = 0;
  let borderTotal = 0;
  for (let x = 0; x < width; x++) {
    borderTotal++;
    if (data[x * 4 + 3] === 0) borderTransparent++;
    if (height > 1) {
      borderTotal++;
      if (data[((height - 1) * width + x) * 4 + 3] === 0) borderTransparent++;
    }
  }
  for (let y = 1; y < height - 1; y++) {
    borderTotal++;
    if (data[y * width * 4 + 3] === 0) borderTransparent++;
    if (width > 1) {
      borderTotal++;
      if (data[(y * width + (width - 1)) * 4 + 3] === 0) borderTransparent++;
    }
  }
  const hasTransparentBackground = borderTotal > 0 && borderTransparent / borderTotal >= 0.1;

  const gridAligned = width % preset.gridSize === 0 && height % preset.gridSize === 0;
  const targetRes = options?.assetClass ? preset.targetResolutions[options.assetClass] : undefined;
  const matchesTargetResolution = targetRes
    ? width === targetRes.width && height === targetRes.height
    : null;

  const minCompliance = options?.minPaletteCompliance ?? (paletteMode === 'painterly' ? 95 : 100);
  const requireTransparent =
    options?.requireTransparentBg ?? preset.backgroundMode !== 'opaque';
  const requireExactSize = options?.requireExactSize ?? Boolean(targetRes);

  const issues: string[] = [];
  if (paletteCompliancePct < minCompliance) {
    issues.push(
      `Palette compliance ${paletteCompliancePct}% is below minimum ${minCompliance}% (${offPalettePixels} off-palette pixels)`,
    );
  }
  if (!gridAligned) {
    issues.push(`Dimensions ${width}x${height} are not aligned to gridSize ${preset.gridSize}`);
  }
  if (requireExactSize && targetRes && !matchesTargetResolution) {
    issues.push(
      `Dimensions ${width}x${height} do not match target resolution ${targetRes.width}x${targetRes.height} for class "${options?.assetClass}"`,
    );
  }
  if (requireTransparent && !hasTransparentBackground) {
    issues.push('Expected transparent background (at least 10% of border pixels transparent)');
  }

  return {
    width,
    height,
    opaquePixels,
    transparentPixels,
    paletteCompliancePct,
    offPalettePixels,
    sampleOffPaletteColors: [...offColors],
    gridAligned,
    matchesTargetResolution,
    hasTransparentBackground,
    passed: issues.length === 0,
    issues,
  };
}
