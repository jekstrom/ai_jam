import type { RgbaImage } from './png.ts';

export interface DespillZone {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface EdgeDespillOptions {
  enabled?: boolean;
  edgeWidth?: number;
  hueMin?: number;
  hueMax?: number;
  minSaturation?: number;
  minBrightness?: number;
  rimStrength?: number;
  rimMaxBrightness?: number;
  rimColor?: string;
  overlapZones?: readonly DespillZone[];
}

/** Return the index of the nearest seed for every pixel, or -1 when no seed exists. */
function nearestSeeds(width: number, height: number, seeds: Uint8Array): Int32Array {
  const size = width * height;
  const first = new Int32Array(size).fill(-1);
  const result = new Int32Array(size).fill(-1);
  const len = Math.max(width, height);
  const f = new Float64Array(len);
  const v = new Int32Array(len);
  const z = new Float64Array(len + 1);

  const transform = (
    count: number,
    start: number,
    stride: number,
    source: Int32Array | null,
    dest: Int32Array,
    horizontal: boolean,
  ): void => {
    let any = false;
    for (let q = 0; q < count; q++) {
      const i = start + q * stride;
      if (source === null) {
        f[q] = seeds[i] ? 0 : Infinity;
      } else {
        const s = source[i]!;
        if (s < 0) f[q] = Infinity;
        else {
          const dx = (i % width) - (s % width);
          const dy = Math.floor(i / width) - Math.floor(s / width);
          f[q] = dx * dx + dy * dy;
        }
      }
      if (f[q] !== Infinity) any = true;
    }
    if (!any) return;
    let k = -1;
    for (let q = 0; q < count; q++) {
      if (f[q] === Infinity) continue;
      if (k === -1) {
        k = 0;
        v[0] = q;
        z[0] = -Infinity;
        z[1] = Infinity;
        continue;
      }
      let intersection = 0;
      while (k >= 0) {
        const p = v[k]!;
        intersection = (f[q]! + q * q - (f[p]! + p * p)) / (2 * q - 2 * p);
        if (intersection > z[k]!) break;
        k--;
      }
      k++;
      v[k] = q;
      z[k] = k === 0 ? -Infinity : intersection;
      z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < count; q++) {
      while (z[k + 1]! < q) k++;
      const p = start + v[k]! * stride;
      dest[start + q * stride] = horizontal ? p : source![p]!;
    }
  };

  for (let y = 0; y < height; y++) transform(width, y * width, 1, null, first, true);
  for (let x = 0; x < width; x++) transform(height, x, width, first, result, false);
  return result;
}

function colorHsv(r: number, g: number, b: number): { hue: number; saturation: number; value: number } {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let hue = 0;
  if (delta > 0) {
    if (max === r) hue = 60 * (((g - b) / delta) % 6);
    else if (max === g) hue = 60 * ((b - r) / delta + 2);
    else hue = 60 * ((r - g) / delta + 4);
    if (hue < 0) hue += 360;
  }
  return { hue, saturation: max === 0 ? 0 : delta / max, value: max / 255 };
}

/**
 * Recolour spill near transparent edges without changing dimensions or alpha.
 * Overlap zones take the nearby interior colour; other edges keep a darker rim.
 */
export function despillEdges(img: RgbaImage, opts: EdgeDespillOptions = {}): RgbaImage {
  const { width, height } = img;
  const src = img.data;
  const data = new Uint8Array(src);
  const out: RgbaImage = { width, height, data };
  if (opts.enabled === false || width === 0 || height === 0) return out;

  const edgeWidth = opts.edgeWidth ?? 12;
  const hueMin = opts.hueMin ?? 60;
  const hueMax = opts.hueMax ?? 170;
  const minSaturation = opts.minSaturation ?? 0.2;
  const minBrightness = opts.minBrightness ?? 0;
  const rimStrength = opts.rimStrength ?? 0.5;
  const rimMaxBrightness = opts.rimMaxBrightness ?? 0.48;

  const inHue = (hue: number): boolean =>
    hueMin <= hueMax ? hue >= hueMin && hue <= hueMax : hue >= hueMin || hue <= hueMax;

  const size = width * height;
  const spill = new Uint8Array(size);
  const sources = new Uint8Array(size);
  const fallbackSources = new Uint8Array(size);
  const overlap = new Uint8Array(size);
  let sourceCount = 0;
  let fallbackCount = 0;

  for (const zone of opts.overlapZones ?? []) {
    const x0 = Math.max(0, Math.ceil(zone.x - 0.5));
    const y0 = Math.max(0, Math.ceil(zone.y - 0.5));
    const x1 = Math.min(width, Math.ceil(zone.x + zone.width - 0.5));
    const y1 = Math.min(height, Math.ceil(zone.y + zone.height - 0.5));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) overlap[y * width + x] = 1;
    }
  }

  for (let p = 0; p < size; p++) {
    const i = p * 4;
    if (src[i + 3] === 0) continue;
    const c = colorHsv(src[i]!, src[i + 1]!, src[i + 2]!);
    const coloured = c.saturation > 0 && inHue(c.hue);
    const chroma = Math.max(src[i]!, src[i + 1]!, src[i + 2]!) - Math.min(src[i]!, src[i + 1]!, src[i + 2]!);
    if (coloured && chroma >= 8 && c.saturation >= minSaturation && c.value >= minBrightness) {
      spill[p] = 1;
    }
    // Prefer opaque interior pixels outside the spill hue as replacement colours.
    if (!coloured || c.saturation < minSaturation * 0.5) {
      fallbackSources[p] = 1;
      fallbackCount++;
      if (src[i + 3]! >= 200) {
        sources[p] = 1;
        sourceCount++;
      }
    }
  }

  if (!spill.includes(1)) return out;
  // Transparent pixels and the area beyond the image border are outside the part.
  const outside = new Uint8Array(size);
  for (let p = 0; p < size; p++) if (src[p * 4 + 3] === 0) outside[p] = 1;
  const edge = nearestSeeds(width, height, outside);
  const distTo = (p: number, q: number): number =>
    Math.hypot((p % width) - (q % width), Math.floor(p / width) - Math.floor(q / width));
  const edgeDistance = new Float32Array(size);
  for (let p = 0; p < size; p++) {
    const x = p % width;
    const y = Math.floor(p / width);
    edgeDistance[p] = Math.min(x + 1, y + 1, width - x, height - y);
    if (edge[p]! >= 0) edgeDistance[p] = Math.min(edgeDistance[p]!, distTo(p, edge[p]!));
  }

  // The pixels immediately beside a spill stroke often carry a dark transitional
  // tint. Prefer clean pixels further inside the part when sampling replacements.
  const nearSpill = nearestSeeds(width, height, spill);
  const interior = new Uint8Array(size);
  let interiorCount = 0;
  for (let p = 0; p < size; p++) {
    if (!sources[p]) continue;
    const separation = nearSpill[p]! >= 0 ? distTo(p, nearSpill[p]!) : Infinity;
    if (separation >= 3 && edgeDistance[p]! >= 4) {
      interior[p] = 1;
      interiorCount++;
    }
  }
  // Thin parts such as hair may have few deep pixels. Use the ordinary clean
  // pixels there rather than copying colours from a distant strand.
  const nearestInterior = interiorCount > 0 ? nearestSeeds(width, height, interior) : null;
  const nearest =
    sourceCount > 0
      ? nearestSeeds(width, height, sources)
      : fallbackCount > 0
        ? nearestSeeds(width, height, fallbackSources)
        : new Int32Array(size).fill(-1);

  const rimTint = opts.rimColor
    ? [1, 3, 5].map((offset) => parseInt(opts.rimColor!.slice(offset, offset + 2), 16))
    : null;

  for (let p = 0; p < size; p++) {
    if (!spill[p]) continue;
    const distance = edgeDistance[p]!;
    if (distance > edgeWidth) continue;

    const i = p * 4;
    const r = src[i]!;
    const g = src[i + 1]!;
    const b = src[i + 2]!;
    let base: [number, number, number];
    let n = nearest[p]!;
    let selected = sourceCount > 0 ? sources : fallbackSources;
    if (nearestInterior) {
      const deep = nearestInterior[p]!;
      if (deep >= 0 && (n < 0 || distTo(p, deep) <= distTo(p, n) + 10)) {
        n = deep;
        selected = interior;
      }
    }
    if (n >= 0) {
      // Average nearby replacement colours to avoid streaks from single pixels.
      const sum = [0, 0, 0];
      let weight = 0;
      const nx = n % width;
      const ny = Math.floor(n / width);
      for (let sy = Math.max(0, ny - 3); sy <= Math.min(height - 1, ny + 3); sy++) {
        for (let sx = Math.max(0, nx - 3); sx <= Math.min(width - 1, nx + 3); sx++) {
          const q = sy * width + sx;
          if (!selected[q]) continue;
          const w = 1 / (1 + (sx - nx) ** 2 + (sy - ny) ** 2);
          sum[0]! += src[q * 4]! * w;
          sum[1]! += src[q * 4 + 1]! * w;
          sum[2]! += src[q * 4 + 2]! * w;
          weight += w;
        }
      }
      base = [sum[0]! / weight, sum[1]! / weight, sum[2]! / weight];
    } else {
      const gray = 0.299 * r + 0.587 * g + 0.114 * b;
      base = [gray, gray, gray];
    }

    if (overlap[p] || rimStrength === 0) {
      // Carry a little of the original brush variation into the replacement.
      const variation = 0.9 + 0.1 * (Math.max(r, g, b) / 255);
      for (let c = 0; c < 3; c++) data[i + c] = Math.round(base[c]! * variation);
      continue;
    }

    const value = Math.max(r, g, b);
    const cap = rimMaxBrightness * 255;
    let target = Math.min(value, cap);
    if (value > cap * 0.65) {
      target = Math.min(target, cap * 0.65 + (value - cap * 0.65) * 0.65);
    }
    const scale = value > 0 ? target / value : 1;
    const rim = [r * scale, g * scale, b * scale];
    if (rimTint) {
      const tintMax = Math.max(rimTint[0]!, rimTint[1]!, rimTint[2]!, 1);
      for (let c = 0; c < 3; c++) {
        rim[c] = rim[c]! * 0.35 + (rimTint[c]! / tintMax) * target * 0.65;
      }
    }
    for (let c = 0; c < 3; c++) {
      data[i + c] = Math.round(base[c]! * (1 - rimStrength) + rim[c]! * rimStrength);
    }
  }
  return out;
}
