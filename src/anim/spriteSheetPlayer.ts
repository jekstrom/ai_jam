/**
 * Frame-accurate 2D Sprite Sheet Animation Player (GodModeAI generated sheets).
 *
 * Plays high-craft multi-frame painted PNG sprite sheets with exact ground-line
 * anchoring, smooth playback/scrubbing, horizontal flip, and reduced-motion support.
 */
import warriorGodmodeMeta from '../../public/assets/art/warrior_godmode/warrior_godmode.json';
import sorceressGodmodeMeta from '../../public/assets/art/sorceress_godmode/sorceress_godmode.json';

export type SpriteSheetCharacterId = 'warrior' | 'sorceress';
export type SpriteSheetClipId = 'idle' | 'walk' | 'attack' | 'attack_heavy' | 'pickup' | 'hurt' | 'die';

export interface SpriteSheetClipMeta {
  readonly id: SpriteSheetClipId;
  readonly relPath: string;
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly cols: number;
  readonly frameCount: number;
  readonly fps: number;
  readonly loop: boolean;
  /** Normalized horizontal foot-center inside each frame cell (0..1). */
  readonly anchorX: number;
  /** Normalized vertical ground line inside each frame cell (0..1, from top). */
  readonly anchorY: number;
  /** Scale multiplier relative to idle character height so attack/die/pickup match scale seamlessly. */
  readonly heightRatio: number;
}

export interface SpriteSheetCharacterManifest {
  readonly id: SpriteSheetCharacterId;
  readonly clips: Readonly<Partial<Record<SpriteSheetClipId, SpriteSheetClipMeta>>>;
}

const MANIFESTS: Readonly<Record<SpriteSheetCharacterId, SpriteSheetCharacterManifest>> = {
  warrior: warriorGodmodeMeta as unknown as SpriteSheetCharacterManifest,
  sorceress: sorceressGodmodeMeta as unknown as SpriteSheetCharacterManifest,
};

const SHEET_IMAGE_CACHE = new Map<string, HTMLImageElement>();

function resolvePublicUrl(relPath: string): string {
  const base = import.meta.env.BASE_URL || './';
  const prefix = base.endsWith('/') ? base : `${base}/`;
  return `${prefix}${relPath}`;
}

function getSheetImage(relPath: string): HTMLImageElement {
  const url = resolvePublicUrl(relPath);
  const existing = SHEET_IMAGE_CACHE.get(url);
  if (existing) return existing;
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  SHEET_IMAGE_CACHE.set(url, img);
  return img;
}

export function preloadSpriteSheetCharacter(charId: SpriteSheetCharacterId): void {
  const manifest = MANIFESTS[charId];
  for (const clip of Object.values(manifest.clips)) {
    if (clip) getSheetImage(clip.relPath);
  }
}

export function hasSpriteSheetClip(charId: string, clipId: SpriteSheetClipId): boolean {
  const manifest = (MANIFESTS as Partial<Record<string, SpriteSheetCharacterManifest>>)[charId];
  return manifest?.clips[clipId] !== undefined;
}

export function getSpriteSheetClipDuration(charId: SpriteSheetCharacterId, clipId: SpriteSheetClipId): number {
  const clip = MANIFESTS[charId].clips[clipId] ?? MANIFESTS[charId].clips.idle;
  if (!clip) return 0.6;
  return clip.frameCount / Math.max(1, clip.fps);
}

export function getSpriteSheetManifest(charId: SpriteSheetCharacterId): SpriteSheetCharacterManifest {
  return MANIFESTS[charId];
}

export function sampleSpriteSheetFrameIndex(
  clip: SpriteSheetClipMeta,
  timeSeconds: number,
  reducedMotion = false,
): number {
  if (reducedMotion) {
    return clip.loop ? 0 : clip.frameCount - 1;
  }
  const safeT = Number.isFinite(timeSeconds) && timeSeconds > 0 ? timeSeconds : 0;
  const rawFrame = Math.floor(safeT * clip.fps);
  if (clip.loop) {
    return ((rawFrame % clip.frameCount) + clip.frameCount) % clip.frameCount;
  }
  return Math.min(clip.frameCount - 1, rawFrame);
}

/**
 * Draw one frame of a GodModeAI painted sprite sheet onto a 2D canvas,
 * anchored cleanly on (rootX, groundY) with uniform character height.
 * Returns true if the sheet image was loaded and drawn, false if still loading.
 */
export function drawSpriteSheetCharacterTo2D(
  ctx: CanvasRenderingContext2D,
  charId: SpriteSheetCharacterId,
  clipId: SpriteSheetClipId,
  timeSeconds: number,
  rootX: number,
  groundY: number,
  targetIdleHeightPx: number,
  flipX = false,
  reducedMotion = false,
): boolean {
  const manifest = (MANIFESTS as Partial<Record<string, SpriteSheetCharacterManifest>>)[charId];
  const clip = manifest?.clips[clipId];
  if (!clip) return false;
  const img = getSheetImage(clip.relPath);
  if (!img.complete || img.naturalWidth === 0) return false;

  const frameIdx = sampleSpriteSheetFrameIndex(clip, timeSeconds, reducedMotion);
  const col = frameIdx % clip.cols;
  const row = Math.floor(frameIdx / clip.cols);
  const sx = col * clip.frameWidth;
  const sy = row * clip.frameHeight;

  const drawH = targetIdleHeightPx * clip.heightRatio;
  const drawW = drawH * (clip.frameWidth / clip.frameHeight);
  const anchorPxX = drawW * clip.anchorX;
  const anchorPxY = drawH * clip.anchorY;

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(rootX, groundY);
  if (flipX) ctx.scale(-1, 1);
  ctx.drawImage(
    img,
    sx,
    sy,
    clip.frameWidth,
    clip.frameHeight,
    -anchorPxX,
    -anchorPxY,
    drawW,
    drawH,
  );
  ctx.restore();
  return true;
}
