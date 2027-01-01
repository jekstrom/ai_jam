import type { SpriteAtlas, SpriteAtlasFrame } from '../assets/schemas.ts';
import {
  FLOATS_PER_SOCKET,
  FLOATS_PER_WORLD_BONE,
  type CompiledRig,
  type RigPoseState,
} from './solver.ts';

export interface RigBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Canvas counterpart of RigAtlasBatch for small DOM stages, with no GPU context. */
export class CanvasRigRenderer {
  private readonly frames: Array<SpriteAtlasFrame | undefined>;
  private readonly matrix = new Float64Array(6);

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
    for (let slot = 0; slot < this.rig.slotCount; slot++) {
      const index = pose.slotAttachments[slot];
      const frame = this.frames[index];
      if (!frame) continue;
      const attachment = this.rig.attachments[index];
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
    context.save();
    context.globalAlpha *= Math.max(0, Math.min(1, opacity));
    context.translate(originX, originY);
    context.scale(scale, -scale);
    for (let order = 0; order < this.rig.slotCount; order++) {
      const slot = pose.drawOrder[order];
      const index = pose.slotAttachments[slot];
      const frame = this.frames[index];
      if (!frame) continue;
      const attachment = this.rig.attachments[index];
      this.transform(pose, slot, index);
      const m = this.matrix;
      const pivotX = attachment.pivotX ?? frame.pivotX * frame.w;
      const pivotY = attachment.pivotY ?? frame.pivotY * frame.h;
      context.save();
      context.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
      // Atlas pixels point down; rig transforms and joint offsets point up.
      context.scale(1, -1);
      context.drawImage(this.image, frame.x, frame.y, frame.w, frame.h, -pivotX, -pivotY, frame.w, frame.h);
      context.restore();
    }
    context.restore();
  }
}
