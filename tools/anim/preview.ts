/**
 * Headless software renderer for rig.preview (single PNG frame, contact sheet PNG,
 * or multi-clip WebM via ffmpeg).
 *
 * Uses the exact same CompiledRig, CompiledClip, RigPlayer, and 2D affine slot math
 * as src/anim/rigRenderer.ts, so headless previews match the WebGPU/WebGL2 renderer.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { SpriteAtlas, SpriteAtlasFrame } from '../../src/assets/schemas.ts';
import { SpriteAtlasSchema } from '../../src/assets/schemas.ts';
import {
  FLOATS_PER_SOCKET,
  FLOATS_PER_WORLD_BONE,
  evaluateMeshVertices,
  type CompiledRig,
  type RigPoseState,
} from '../../src/anim/solver.ts';
import type { RigPlayer } from '../../src/anim/player.ts';
import { readImageFile, writePngFile, type RgbaImage } from '../assets/png.ts';

// Minimal 5x7 uppercase/digit bitmap font for legible HUD labels in previews.
const FONT_5X7: Readonly<Record<string, readonly string[]>> = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '0': ['01110', '10011', '10101', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '_': ['00000', '00000', '00000', '00000', '00000', '00000', '11111'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
};

function drawText(
  img: RgbaImage,
  text: string,
  startX: number,
  startY: number,
  scale: number,
  r: number,
  g: number,
  b: number,
): void {
  const upper = text.toUpperCase();
  let cx = startX;
  for (let i = 0; i < upper.length; i++) {
    const glyph = FONT_5X7[upper[i]] ?? FONT_5X7[' '];
    for (let row = 0; row < 7; row++) {
      const line = glyph[row];
      for (let col = 0; col < 5; col++) {
        if (line[col] !== '1') continue;
        for (let sy = 0; sy < scale; sy++) {
          const py = startY + row * scale + sy;
          if (py < 0 || py >= img.height) continue;
          for (let sx = 0; sx < scale; sx++) {
            const px = cx + col * scale + sx;
            if (px < 0 || px >= img.width) continue;
            const idx = (py * img.width + px) * 4;
            img.data[idx] = r;
            img.data[idx + 1] = g;
            img.data[idx + 2] = b;
            img.data[idx + 3] = 255;
          }
        }
      }
    }
    cx += 6 * scale;
  }
}

export interface LoadedAtlas {
  atlas: SpriteAtlas;
  image: RgbaImage;
  partLookup: Map<string, SpriteAtlasFrame>;
}

export function loadAtlasFromFiles(atlasJsonPath: string, atlasPngPath: string): LoadedAtlas {
  const atlas = SpriteAtlasSchema.parse(JSON.parse(readFileSync(atlasJsonPath, 'utf8')));
  const image = readImageFile(atlasPngPath);
  const partLookup = new Map<string, SpriteAtlasFrame>();
  for (const [name, frame] of Object.entries<SpriteAtlasFrame>(atlas.frames)) {
    if (frame.part) partLookup.set(frame.part, frame);
    if (!partLookup.has(name)) partLookup.set(name, frame);
  }
  return { atlas, image, partLookup };
}

export interface RasterizeOptions {
  width: number;
  height: number;
  originX: number;
  originY: number;
  scale: number;
  label?: string;
  groundYRig?: number;
}

function clearFrame(out: RgbaImage, groundScreenY: number): void {
  const d = out.data;
  const w = out.width;
  const h = out.height;
  for (let y = 0; y < h; y++) {
    // Subtle dark slate backdrop gradient.
    const t = y / Math.max(1, h - 1);
    const bgR = Math.round(22 + t * 10);
    const bgG = Math.round(20 + t * 8);
    const bgB = Math.round(29 + t * 14);
    const isGround = Math.abs(y - groundScreenY) <= 1;
    const r = isGround ? 74 : bgR;
    const g = isGround ? 64 : bgG;
    const b = isGround ? 96 : bgB;
    let rowIdx = y * w * 4;
    for (let x = 0; x < w; x++) {
      d[rowIdx] = r;
      d[rowIdx + 1] = g;
      d[rowIdx + 2] = b;
      d[rowIdx + 3] = 255;
      rowIdx += 4;
    }
  }
}

/**
 * Rasterize a solved rig pose into an RGBA buffer using exact inverse-affine
 * mapping with bilinear sampling, matching src/anim/rigRenderer.ts.
 */
export function rasterizePoseInto(
  rig: CompiledRig,
  pose: RigPoseState,
  loadedAtlas: LoadedAtlas,
  out: RgbaImage,
  opts: RasterizeOptions,
): void {
  const unitScale = opts.scale / rig.pixelsPerUnit;
  const groundRigY = opts.groundYRig ?? -340;
  const groundScreenY = Math.round(opts.originY - groundRigY * unitScale);
  clearFrame(out, groundScreenY);

  const W = pose.worldTransforms;
  const SW = pose.socketWorld;
  const src = loadedAtlas.image;
  const srcData = src.data;
  const srcW = src.width;
  const dstData = out.data;
  const dstW = out.width;
  const dstH = out.height;

  const meshScratch = rig.maxMeshVertices > 0 ? new Float32Array(rig.maxMeshVertices * 2) : null;

  for (let orderPos = 0; orderPos < rig.slotCount; orderPos++) {
    const slotIdx = pose.drawOrder[orderPos];
    const attIdx = pose.slotAttachments[slotIdx];
    if (attIdx < 0) continue;

    const att = rig.attachments[attIdx];
    const frame = loadedAtlas.partLookup.get(att.part);
    if (!frame) continue;
    const isAdditive = rig.slotBlendMode[slotIdx] === 1;

    if (att.mesh && meshScratch) {
      const mesh = att.mesh;
      evaluateMeshVertices(mesh, pose, meshScratch);
      const tris = mesh.triangles;
      const uvs = mesh.uvs;
      for (let ti = 0; ti < tris.length; ti += 3) {
        const i0 = tris[ti];
        const i1 = tris[ti + 1];
        const i2 = tris[ti + 2];
        const x0 = opts.originX + meshScratch[i0 * 2] * unitScale;
        const y0 = opts.originY - meshScratch[i0 * 2 + 1] * unitScale;
        const x1 = opts.originX + meshScratch[i1 * 2] * unitScale;
        const y1 = opts.originY - meshScratch[i1 * 2 + 1] * unitScale;
        const x2 = opts.originX + meshScratch[i2 * 2] * unitScale;
        const y2 = opts.originY - meshScratch[i2 * 2 + 1] * unitScale;

        const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
        if (Math.abs(area) < 1e-4) continue;
        const invArea = 1 / area;

        const u0 = uvs[i0 * 2] * (frame.w - 1);
        const v0 = uvs[i0 * 2 + 1] * (frame.h - 1);
        const u1 = uvs[i1 * 2] * (frame.w - 1);
        const v1 = uvs[i1 * 2 + 1] * (frame.h - 1);
        const u2 = uvs[i2 * 2] * (frame.w - 1);
        const v2 = uvs[i2 * 2 + 1] * (frame.h - 1);

        const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
        const maxX = Math.min(dstW - 1, Math.ceil(Math.max(x0, x1, x2)));
        const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
        const maxY = Math.min(dstH - 1, Math.ceil(Math.max(y0, y1, y2)));

        for (let py = minY; py <= maxY; py++) {
          const sy = py + 0.5;
          for (let px = minX; px <= maxX; px++) {
            const sx = px + 0.5;
            const w0 = ((x1 - sx) * (y2 - sy) - (x2 - sx) * (y1 - sy)) * invArea;
            const w1 = ((x2 - sx) * (y0 - sy) - (x0 - sx) * (y2 - sy)) * invArea;
            const w2 = 1 - w0 - w1;
            if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;

            const lx = Math.max(0, Math.min(frame.w - 1.001, w0 * u0 + w1 * u1 + w2 * u2));
            const ly = Math.max(0, Math.min(frame.h - 1.001, w0 * v0 + w1 * v1 + w2 * v2));
            const ix = Math.floor(lx);
            const iy = Math.floor(ly);
            const fx = lx - ix;
            const fy = ly - iy;
            const ax = frame.x + ix;
            const ay = frame.y + iy;
            const i00 = (ay * srcW + ax) * 4;
            const i10 = i00 + 4;
            const i01 = i00 + srcW * 4;
            const i11 = i01 + 4;
            const b00 = (1 - fx) * (1 - fy);
            const b10 = fx * (1 - fy);
            const b01 = (1 - fx) * fy;
            const b11 = fx * fy;
            const a00 = srcData[i00 + 3] * b00;
            const a10 = srcData[i10 + 3] * b10;
            const a01 = srcData[i01 + 3] * b01;
            const a11 = srcData[i11 + 3] * b11;
            const sa = a00 + a10 + a01 + a11;
            if (sa < 2) continue;

            const pr = (srcData[i00] * a00 + srcData[i10] * a10 + srcData[i01] * a01 + srcData[i11] * a11) / 255;
            const pg = (srcData[i00 + 1] * a00 + srcData[i10 + 1] * a10 + srcData[i01 + 1] * a01 + srcData[i11 + 1] * a11) / 255;
            const pb = (srcData[i00 + 2] * a00 + srcData[i10 + 2] * a10 + srcData[i01 + 2] * a01 + srcData[i11 + 2] * a11) / 255;
            const dIdx = (py * dstW + px) * 4;
            if (isAdditive) {
              dstData[dIdx] = Math.min(255, Math.round(dstData[dIdx] + pr));
              dstData[dIdx + 1] = Math.min(255, Math.round(dstData[dIdx + 1] + pg));
              dstData[dIdx + 2] = Math.min(255, Math.round(dstData[dIdx + 2] + pb));
            } else {
              const invAlpha = 1 - sa / 255;
              dstData[dIdx] = Math.min(255, Math.round(pr + dstData[dIdx] * invAlpha));
              dstData[dIdx + 1] = Math.min(255, Math.round(pg + dstData[dIdx + 1] * invAlpha));
              dstData[dIdx + 2] = Math.min(255, Math.round(pb + dstData[dIdx + 2] * invAlpha));
            }
            dstData[dIdx + 3] = 255;
          }
        }
      }
      continue;
    }

    let worldOverrideSocket = -1;
    for (let s = 0; s < rig.socketCount; s++) {
      if (rig.socketDrivenSlot[s] === slotIdx && SW[s * FLOATS_PER_SOCKET + 3] === 1) {
        worldOverrideSocket = s;
        break;
      }
    }

    let ma: number;
    let mb: number;
    let mc: number;
    let md: number;
    let tx: number;
    let ty: number;

    if (worldOverrideSocket >= 0) {
      const sOff = worldOverrideSocket * FLOATS_PER_SOCKET;
      const sx = SW[sOff];
      const sy = SW[sOff + 1];
      const sr = SW[sOff + 2];
      const cosR = Math.cos(sr);
      const sinR = Math.sin(sr);
      ma = cosR * att.scaleX * unitScale;
      mb = sinR * att.scaleX * unitScale;
      mc = -sinR * att.scaleY * unitScale;
      md = cosR * att.scaleY * unitScale;
      tx = sx * unitScale;
      ty = sy * unitScale;
    } else {
      const bIdx = rig.slotBoneIndex[slotIdx];
      const bOff = bIdx * FLOATS_PER_WORLD_BONE;
      const ba = W[bOff];
      const bb = W[bOff + 1];
      const bc = W[bOff + 2];
      const bd = W[bOff + 3];
      const btx = W[bOff + 4];
      const bty = W[bOff + 5];

      const cosR = Math.cos(att.rotRad);
      const sinR = Math.sin(att.rotRad);
      const la = cosR * att.scaleX;
      const lb = sinR * att.scaleX;
      const lc = -sinR * att.scaleY;
      const ld = cosR * att.scaleY;

      ma = (ba * la + bc * lb) * unitScale;
      mb = (bb * la + bd * lb) * unitScale;
      mc = (ba * lc + bc * ld) * unitScale;
      md = (bb * lc + bd * ld) * unitScale;
      tx = (ba * att.x + bc * att.y + btx) * unitScale;
      ty = (bb * att.x + bd * att.y + bty) * unitScale;
    }

    const pivotX = att.pivotX !== undefined ? att.pivotX : frame.pivotX * frame.w;
    const pivotY = att.pivotY !== undefined ? att.pivotY : frame.pivotY * frame.h;

    // Map local image pixel (lx, ly) -> screen pixel (sx, sy):
    // rigLocalX = lx - pivotX, rigLocalY = pivotY - ly
    // screenX = originX + (ma * rigLocalX + mc * rigLocalY + tx)
    // screenY = originY - (mb * rigLocalX + md * rigLocalY + ty)
    const det = ma * md - mb * mc;
    if (Math.abs(det) < 1e-8) continue;
    const invDet = 1 / det;

    // Compute screen-space bounding box of the 4 frame corners.
    const c0x = -pivotX;
    const c1x = frame.w - pivotX;
    const c0y = pivotY;
    const c1y = pivotY - frame.h;

    const sx0 = opts.originX + ma * c0x + mc * c0y + tx;
    const sy0 = opts.originY - (mb * c0x + md * c0y + ty);
    const sx1 = opts.originX + ma * c1x + mc * c0y + tx;
    const sy1 = opts.originY - (mb * c1x + md * c0y + ty);
    const sx2 = opts.originX + ma * c1x + mc * c1y + tx;
    const sy2 = opts.originY - (mb * c1x + md * c1y + ty);
    const sx3 = opts.originX + ma * c0x + mc * c1y + tx;
    const sy3 = opts.originY - (mb * c0x + md * c1y + ty);

    const minX = Math.max(0, Math.floor(Math.min(sx0, sx1, sx2, sx3)));
    const maxX = Math.min(dstW - 1, Math.ceil(Math.max(sx0, sx1, sx2, sx3)));
    const minY = Math.max(0, Math.floor(Math.min(sy0, sy1, sy2, sy3)));
    const maxY = Math.min(dstH - 1, Math.ceil(Math.max(sy0, sy1, sy2, sy3)));

    for (let py = minY; py <= maxY; py++) {
      const wy = opts.originY - py - ty;
      for (let px = minX; px <= maxX; px++) {
        const wx = px - opts.originX - tx;
        const rigLocalX = (md * wx - mc * wy) * invDet;
        const rigLocalY = (-mb * wx + ma * wy) * invDet;
        const lx = rigLocalX + pivotX;
        const ly = pivotY - rigLocalY;
        if (lx < 0 || ly < 0 || lx >= frame.w - 1 || ly >= frame.h - 1) continue;

        const ix = Math.floor(lx);
        const iy = Math.floor(ly);
        const fx = lx - ix;
        const fy = ly - iy;

        const ax = frame.x + ix;
        const ay = frame.y + iy;
        const i00 = (ay * srcW + ax) * 4;
        const i10 = i00 + 4;
        const i01 = i00 + srcW * 4;
        const i11 = i01 + 4;

        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;

        // Premultiplied-alpha bilinear filter so transparent/keyed neighbor pixels cannot bleed color.
        const a00 = srcData[i00 + 3] * w00;
        const a10 = srcData[i10 + 3] * w10;
        const a01 = srcData[i01 + 3] * w01;
        const a11 = srcData[i11 + 3] * w11;
        const sa = a00 + a10 + a01 + a11;
        if (sa < 2) continue;

        const pr =
          (srcData[i00] * a00 +
            srcData[i10] * a10 +
            srcData[i01] * a01 +
            srcData[i11] * a11) / 255;
        const pg =
          (srcData[i00 + 1] * a00 +
            srcData[i10 + 1] * a10 +
            srcData[i01 + 1] * a01 +
            srcData[i11 + 1] * a11) / 255;
        const pb =
          (srcData[i00 + 2] * a00 +
            srcData[i10 + 2] * a10 +
            srcData[i01 + 2] * a01 +
            srcData[i11 + 2] * a11) / 255;

        const dIdx = (py * dstW + px) * 4;
        if (isAdditive) {
          dstData[dIdx] = Math.min(255, Math.round(dstData[dIdx] + pr));
          dstData[dIdx + 1] = Math.min(255, Math.round(dstData[dIdx + 1] + pg));
          dstData[dIdx + 2] = Math.min(255, Math.round(dstData[dIdx + 2] + pb));
        } else {
          const invAlpha = 1 - sa / 255;
          dstData[dIdx] = Math.min(255, Math.round(pr + dstData[dIdx] * invAlpha));
          dstData[dIdx + 1] = Math.min(255, Math.round(pg + dstData[dIdx + 1] * invAlpha));
          dstData[dIdx + 2] = Math.min(255, Math.round(pb + dstData[dIdx + 2] * invAlpha));
        }
        dstData[dIdx + 3] = 255;
      }
    }
  }

  if (opts.label) {
    drawText(out, opts.label, 14, 14, 2, 232, 218, 255);
  }
}

export function renderFrameToPng(
  player: RigPlayer,
  loadedAtlas: LoadedAtlas,
  outputPath: string,
  opts: RasterizeOptions,
): { bytes: number } {
  const img: RgbaImage = {
    width: opts.width,
    height: opts.height,
    data: new Uint8Array(opts.width * opts.height * 4),
  };
  rasterizePoseInto(player.rig, player.pose, loadedAtlas, img, opts);
  mkdirSync(dirname(outputPath), { recursive: true });
  writePngFile(outputPath, img);
  return { bytes: existsSync(outputPath) ? readFileSync(outputPath).byteLength : 0 };
}

export function renderClipsToWebm(
  player: RigPlayer,
  loadedAtlas: LoadedAtlas,
  clipIds: readonly string[],
  outputPath: string,
  opts: {
    width: number;
    height: number;
    fps: number;
    scale: number;
    repeatsPerLoopClip?: number;
  },
): { frames: number; durationSeconds: number; bytes: number } {
  mkdirSync(dirname(outputPath), { recursive: true });
  const frameBuf: RgbaImage = {
    width: opts.width,
    height: opts.height,
    data: new Uint8Array(opts.width * opts.height * 4),
  };
  const dt = 1 / opts.fps;
  const repeats = opts.repeatsPerLoopClip ?? 2;

  const chunks: Uint8Array[] = [];
  let totalFrames = 0;

  for (const clipId of clipIds) {
    const clip = player.getClip(clipId);
    if (!clip) continue;
    player.play(clipId, 0);
    const playSeconds = clip.loop ? clip.duration * repeats : clip.duration + 0.25;
    const frameCount = Math.max(1, Math.round(playSeconds * opts.fps));
    for (let f = 0; f < frameCount; f++) {
      const t = f * dt;
      player.seek(t);
      rasterizePoseInto(player.rig, player.pose, loadedAtlas, frameBuf, {
        width: opts.width,
        height: opts.height,
        originX: Math.round(opts.width * 0.5),
        originY: Math.round(opts.height * 0.52),
        scale: opts.scale,
        label: `${player.rig.id}  ${clipId}  ${t.toFixed(2)}S`,
      });
      chunks.push(new Uint8Array(frameBuf.data));
      totalFrames++;
    }
  }

  const rawVideo = Buffer.concat(chunks);
  const res = spawnSync(
    'ffmpeg',
    [
      '-y',
      '-f', 'rawvideo',
      '-pix_fmt', 'rgba',
      '-s', `${opts.width}x${opts.height}`,
      '-r', String(opts.fps),
      '-i', 'pipe:0',
      '-c:v', 'libvpx',
      '-b:v', '2500k',
      '-pix_fmt', 'yuv420p',
      '-auto-alt-ref', '0',
      outputPath,
    ],
    { input: rawVideo, maxBuffer: 64 * 1024 * 1024 },
  );

  if (res.status !== 0) {
    throw new Error(`ffmpeg WebM encode failed: ${res.stderr?.toString('utf8') ?? String(res.error)}`);
  }

  const bytes = existsSync(outputPath) ? readFileSync(outputPath).byteLength : 0;
  return {
    frames: totalFrames,
    durationSeconds: Number((totalFrames / opts.fps).toFixed(3)),
    bytes,
  };
}

export function renderContactSheetToPng(
  player: RigPlayer,
  loadedAtlas: LoadedAtlas,
  poses: ReadonlyArray<{ clipId: string; time: number; label: string }>,
  outputPath: string,
  opts: { cellWidth: number; cellHeight: number; columns: number; scale: number },
): { width: number; height: number; bytes: number } {
  const cols = Math.max(1, opts.columns);
  const rows = Math.max(1, Math.ceil(poses.length / cols));
  const sheetW = cols * opts.cellWidth;
  const sheetH = rows * opts.cellHeight;
  const sheet: RgbaImage = {
    width: sheetW,
    height: sheetH,
    data: new Uint8Array(sheetW * sheetH * 4),
  };
  const cell: RgbaImage = {
    width: opts.cellWidth,
    height: opts.cellHeight,
    data: new Uint8Array(opts.cellWidth * opts.cellHeight * 4),
  };

  for (let i = 0; i < poses.length; i++) {
    const p = poses[i];
    player.play(p.clipId, 0);
    player.seek(p.time);
    rasterizePoseInto(player.rig, player.pose, loadedAtlas, cell, {
      width: opts.cellWidth,
      height: opts.cellHeight,
      originX: Math.round(opts.cellWidth * 0.5),
      originY: Math.round(opts.cellHeight * 0.52),
      scale: opts.scale,
      label: p.label,
    });

    const col = i % cols;
    const row = Math.floor(i / cols);
    const dstX0 = col * opts.cellWidth;
    const dstY0 = row * opts.cellHeight;
    for (let y = 0; y < opts.cellHeight; y++) {
      const srcRow = y * opts.cellWidth * 4;
      const dstRow = ((dstY0 + y) * sheetW + dstX0) * 4;
      sheet.data.set(cell.data.subarray(srcRow, srcRow + opts.cellWidth * 4), dstRow);
    }
  }

  mkdirSync(dirname(outputPath), { recursive: true });
  writePngFile(outputPath, sheet);
  const bytes = existsSync(outputPath) ? readFileSync(outputPath).byteLength : 0;
  return { width: sheetW, height: sheetH, bytes };
}
