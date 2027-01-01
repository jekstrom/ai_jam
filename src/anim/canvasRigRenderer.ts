import type { SpriteAtlas, SpriteAtlasFrame } from '../assets/schemas.ts';
import {
  FLOATS_PER_SOCKET,
  FLOATS_PER_WORLD_BONE,
  evaluateMeshVertices,
  type CompiledMesh,
  type CompiledRig,
  type RigPoseState,
} from './solver.ts';

export interface RigBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * Draw one textured triangle from atlas pixels (u, v) to rig-space world coords (x, y)
 * using an exact affine transform + subpixel edge bleed so adjacent mesh triangles have zero seams.
 */
function drawTexturedTriangle(
  ctx: CanvasRenderingContext2D,
  image: CanvasImageSource,
  frame: SpriteAtlasFrame,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  u2: number,
  v2: number,
  expandRigUnits: number,
): void {
  const denom = (u0 - u2) * (v1 - v2) - (u1 - u2) * (v0 - v2);
  if (Math.abs(denom) < 1e-6) return;
  const inv = 1 / denom;

  const a = ((x0 - x2) * (v1 - v2) - (x1 - x2) * (v0 - v2)) * inv;
  const b = ((y0 - y2) * (v1 - v2) - (y1 - y2) * (v0 - v2)) * inv;
  const c = ((u0 - u2) * (x1 - x2) - (u1 - u2) * (x0 - x2)) * inv;
  const d = ((u0 - u2) * (y1 - y2) - (u1 - u2) * (y0 - y2)) * inv;
  const e = x2 - a * u2 - c * v2;
  const f = y2 - b * u2 - d * v2;

  // Expand clip polygon slightly outward from centroid to prevent MSAA hairline seams between triangles.
  const cx = (x0 + x1 + x2) / 3;
  const cy = (y0 + y1 + y2) / 3;
  const ex = (px: number, py: number): [number, number] => {
    const dx = px - cx;
    const dy = py - cy;
    const len = Math.hypot(dx, dy);
    if (len < 1e-5 || expandRigUnits <= 0) return [px, py];
    return [px + (dx / len) * expandRigUnits, py + (dy / len) * expandRigUnits];
  };
  const [px0, py0] = ex(x0, y0);
  const [px1, py1] = ex(x1, y1);
  const [px2, py2] = ex(x2, y2);

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(px0, py0);
  ctx.lineTo(px1, py1);
  ctx.lineTo(px2, py2);
  ctx.closePath();
  ctx.clip();
  ctx.transform(a, b, c, d, e, f);
  ctx.drawImage(image, frame.x, frame.y, frame.w, frame.h, frame.x, frame.y, frame.w, frame.h);
  ctx.restore();
}

/** Canvas counterpart of RigAtlasBatch for small DOM stages, supporting weighted meshes & additive VFX. */
export class CanvasRigRenderer {
  private readonly frames: Array<SpriteAtlasFrame | undefined>;
  private readonly matrix = new Float64Array(6);
  private readonly meshScratch: Float32Array;

  constructor(
    private readonly rig: CompiledRig,
    atlas: SpriteAtlas,
    private readonly image: CanvasImageSource,
  ) {
    const lookup = new Map<string, SpriteAtlasFrame>();
    for (const [name, frame] of Object.entries(atlas.frames)) {
      if (frame.part) lookup.set(frame.part, frame);
      if (!lookup.has(name)) lookup.set(name, frame);
    }
    this.frames = rig.attachments.map((attachment) => lookup.get(attachment.part));
    if (this.frames.some((frame) => !frame)) throw new Error(`Atlas is missing parts for ${rig.id}`);
    this.meshScratch = new Float32Array(Math.max(0, rig.maxMeshVertices * 2));
  }

  private drawMesh(
    context: CanvasRenderingContext2D,
    mesh: CompiledMesh,
    frame: SpriteAtlasFrame,
    pose: RigPoseState,
    unit: number,
    expandRigUnits: number,
  ): void {
    evaluateMeshVertices(mesh, pose, this.meshScratch);
    const verts = this.meshScratch;
    const uvs = mesh.uvs;
    const tris = mesh.triangles;
    const fx = frame.x;
    const fy = frame.y;
    const fw = frame.w;
    const fh = frame.h;
    for (let i = 0; i < tris.length; i += 3) {
      const i0 = tris[i];
      const i1 = tris[i + 1];
      const i2 = tris[i + 2];
      drawTexturedTriangle(
        context,
        this.image,
        frame,
        verts[i0 * 2] * unit,
        verts[i0 * 2 + 1] * unit,
        verts[i1 * 2] * unit,
        verts[i1 * 2 + 1] * unit,
        verts[i2 * 2] * unit,
        verts[i2 * 2 + 1] * unit,
        fx + uvs[i0 * 2] * fw,
        fy + uvs[i0 * 2 + 1] * fh,
        fx + uvs[i1 * 2] * fw,
        fy + uvs[i1 * 2 + 1] * fh,
        fx + uvs[i2 * 2] * fw,
        fy + uvs[i2 * 2 + 1] * fh,
        expandRigUnits,
      );
    }
  }

  private transform(pose: RigPoseState, slot: number, attachmentIndex: number): void {
    const rig = this.rig;
    const attachment = rig.attachments[attachmentIndex];
    const m = this.matrix;
    const unit = 1 / rig.pixelsPerUnit;
    for (let socket = 0; socket < rig.socketCount; socket++) {
      const offset = socket * FLOATS_PER_SOCKET;
      if (rig.socketDrivenSlot[socket] !== slot || pose.socketWorld[offset + 3] !== 1) continue;
      const rotation = pose.socketWorld[offset + 2];
      const cos = Math.cos(rotation);
      const sin = Math.sin(rotation);
      m[0] = cos * attachment.scaleX * unit;
      m[1] = sin * attachment.scaleX * unit;
      m[2] = -sin * attachment.scaleY * unit;
      m[3] = cos * attachment.scaleY * unit;
      m[4] = pose.socketWorld[offset] * unit;
      m[5] = pose.socketWorld[offset + 1] * unit;
      return;
    }

    const offset = rig.slotBoneIndex[slot] * FLOATS_PER_WORLD_BONE;
    const world = pose.worldTransforms;
    const cos = Math.cos(attachment.rotRad);
    const sin = Math.sin(attachment.rotRad);
    const a = cos * attachment.scaleX;
    const b = sin * attachment.scaleX;
    const c = -sin * attachment.scaleY;
    const d = cos * attachment.scaleY;
    m[0] = (world[offset] * a + world[offset + 2] * b) * unit;
    m[1] = (world[offset + 1] * a + world[offset + 3] * b) * unit;
    m[2] = (world[offset] * c + world[offset + 2] * d) * unit;
    m[3] = (world[offset + 1] * c + world[offset + 3] * d) * unit;
    m[4] = (world[offset] * attachment.x + world[offset + 2] * attachment.y + world[offset + 4]) * unit;
    m[5] = (world[offset + 1] * attachment.x + world[offset + 3] * attachment.y + world[offset + 5]) * unit;
  }

  /** Extends caller-owned bounds; sampled once at load so playback never changes the framing. */
  includeBounds(pose: RigPoseState, bounds: RigBounds): void {
    const unit = 1 / this.rig.pixelsPerUnit;
    for (let slot = 0; slot < this.rig.slotCount; slot++) {
      const index = pose.slotAttachments[slot];
      if (index < 0) continue;
      const frame = this.frames[index];
      if (!frame) continue;
      const attachment = this.rig.attachments[index];
      if (attachment.mesh) {
        evaluateMeshVertices(attachment.mesh, pose, this.meshScratch);
        const vCount = attachment.mesh.vertexCount;
        for (let v = 0; v < vCount; v++) {
          const wx = this.meshScratch[v * 2] * unit;
          const wy = this.meshScratch[v * 2 + 1] * unit;
          bounds.minX = Math.min(bounds.minX, wx);
          bounds.maxX = Math.max(bounds.maxX, wx);
          bounds.minY = Math.min(bounds.minY, wy);
          bounds.maxY = Math.max(bounds.maxY, wy);
        }
        continue;
      }
      this.transform(pose, slot, index);
      const m = this.matrix;
      const pivotX = attachment.pivotX ?? frame.pivotX * frame.w;
      const pivotY = attachment.pivotY ?? frame.pivotY * frame.h;
      for (let corner = 0; corner < 4; corner++) {
        const x = (corner & 1 ? frame.w : 0) - pivotX;
        const y = pivotY - (corner & 2 ? frame.h : 0);
        const worldX = m[0] * x + m[2] * y + m[4];
        const worldY = m[1] * x + m[3] * y + m[5];
        bounds.minX = Math.min(bounds.minX, worldX);
        bounds.maxX = Math.max(bounds.maxX, worldX);
        bounds.minY = Math.min(bounds.minY, worldY);
        bounds.maxY = Math.max(bounds.maxY, worldY);
      }
    }
  }

  /** Draw the rig positioned at a specific screen origin (rootScreenX, rootScreenY) and scalePx. */
  drawAt(
    context: CanvasRenderingContext2D,
    pose: RigPoseState,
    rootScreenX: number,
    rootScreenY: number,
    scalePx: number,
    flipX = false,
    opacity = 1,
  ): void {
    const unit = 1 / this.rig.pixelsPerUnit;
    const absScale = Math.max(1e-4, Math.abs(scalePx));
    const expandRigUnits = 0.65 / absScale;
    context.save();
    context.globalAlpha *= Math.max(0, Math.min(1, opacity));
    context.translate(rootScreenX, rootScreenY);
    context.scale(flipX ? -scalePx : scalePx, -scalePx);
    for (let order = 0; order < this.rig.slotCount; order++) {
      const slot = pose.drawOrder[order];
      const index = pose.slotAttachments[slot];
      if (index < 0) continue;
      const frame = this.frames[index];
      if (!frame) continue;
      const attachment = this.rig.attachments[index];
      const isAdditive = this.rig.slotBlendMode[slot] === 1;
      context.save();
      if (isAdditive) context.globalCompositeOperation = 'lighter';
      if (attachment.mesh) {
        this.drawMesh(context, attachment.mesh, frame, pose, unit, expandRigUnits);
      } else {
        this.transform(pose, slot, index);
        const m = this.matrix;
        const pivotX = attachment.pivotX ?? frame.pivotX * frame.w;
        const pivotY = attachment.pivotY ?? frame.pivotY * frame.h;
        context.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
        // Atlas pixels point down; rig transforms and joint offsets point up.
        context.scale(1, -1);
        context.drawImage(this.image, frame.x, frame.y, frame.w, frame.h, -pivotX, -pivotY, frame.w, frame.h);
      }
      context.restore();
    }
    context.restore();
  }

  draw(
    context: CanvasRenderingContext2D,
    pose: RigPoseState,
    bounds: RigBounds,
    width: number,
    height: number,
    opacity = 1,
  ): void {
    const scale = Math.min(width / (bounds.maxX - bounds.minX), height / (bounds.maxY - bounds.minY)) * 0.9;
    const originX = width / 2 - (bounds.minX + bounds.maxX) / 2 * scale;
    const originY = height / 2 + (bounds.minY + bounds.maxY) / 2 * scale;
    this.drawAt(context, pose, originX, originY, scale, false, opacity);
  }
}
