/**
 * Full-window viewport scaling with letterboxing, plus a fullscreen toggle.
 * Adapted from an earlier prototype by James Ekstrom (see REUSE.md).
 */
import { CANVAS_H, CANVAS_W } from '../engine/config.ts';

const MAX_DEVICE_PIXEL_RATIO = 2;
const MAX_BACKING_SCALE = 4; // 3840 x 2160

export function computeViewport(width: number, height: number, devicePixelRatio: number) {
  const scale = Math.min(width / CANVAS_W, height / CANVAS_H);
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const backingScale = Math.min(scale * Math.min(dpr, MAX_DEVICE_PIXEL_RATIO), MAX_BACKING_SCALE);
  return {
    scale,
    left: Math.max(0, (width - CANVAS_W * scale) / 2),
    top: Math.max(0, (height - CANVAS_H * scale) / 2),
    backingWidth: Math.max(1, Math.round(CANVAS_W * backingScale)),
    backingHeight: Math.max(1, Math.round(CANVAS_H * backingScale)),
  };
}

interface FullscreenDocument extends Document {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface FullscreenElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

export function fullscreenSupported(): boolean {
  const doc = document as FullscreenDocument;
  const root = document.documentElement as FullscreenElement;
  if (typeof root.requestFullscreen === 'function') return doc.fullscreenEnabled !== false;
  if (typeof root.webkitRequestFullscreen === 'function') return doc.webkitFullscreenEnabled !== false;
  return false;
}

export function isFullscreen(): boolean {
  const doc = document as FullscreenDocument;
  return Boolean(doc.fullscreenElement ?? doc.webkitFullscreenElement);
}

export const FULLSCREEN_CHANGE_EVENTS = ['fullscreenchange', 'webkitfullscreenchange'] as const;

// The whole page enters full screen so letterboxing and the stage transform keep working.
let fullscreenPending = false;

export async function toggleFullscreen(): Promise<void> {
  if (!fullscreenSupported() || fullscreenPending) return;
  fullscreenPending = true;
  try {
    const doc = document as FullscreenDocument;
    const root = document.documentElement as FullscreenElement;
    if (isFullscreen()) {
      if (typeof doc.exitFullscreen === 'function') await doc.exitFullscreen();
      else await doc.webkitExitFullscreen?.();
    } else if (typeof root.requestFullscreen === 'function') {
      await root.requestFullscreen();
    } else {
      await root.webkitRequestFullscreen?.();
    }
  } catch {
    // The browser may deny full screen; the app stays usable in the window.
  } finally {
    fullscreenPending = false;
  }
}

export function startViewport(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  onChange: () => void = () => {}
): { beginFrame: () => void } {
  const app = document.getElementById('app') as HTMLElement;
  const stage = document.getElementById('stage-shell') as HTMLElement;
  let lastWidth = -1;
  let lastHeight = -1;
  let lastDpr = -1;

  function update(): void {
    const rect = app.getBoundingClientRect();
    const width = rect.width;
    const height = rect.height;
    const dpr = window.devicePixelRatio || 1;
    if (width <= 0 || height <= 0) return;

    if (width !== lastWidth || height !== lastHeight || dpr !== lastDpr) {
      lastWidth = width;
      lastHeight = height;
      lastDpr = dpr;
      const v = computeViewport(width, height, dpr);
      stage.style.transform = `translate(${v.left}px, ${v.top}px) scale(${v.scale})`;
      if (canvas.width !== v.backingWidth) canvas.width = v.backingWidth;
      if (canvas.height !== v.backingHeight) canvas.height = v.backingHeight;
      onChange();
    }
  }

  window.addEventListener('resize', update);
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(update);
    observer.observe(app);
  }
  for (const event of FULLSCREEN_CHANGE_EVENTS) document.addEventListener(event, update);
  update();

  return {
    beginFrame(): void {
      // Also catches device-pixel-ratio changes when the window moves to another monitor.
      update();
      ctx.setTransform(canvas.width / CANVAS_W, 0, 0, canvas.height / CANVAS_H, 0, 0);
    },
  };
}
