import type { SpriteAtlas } from '../assets/schemas.ts';
import {
  buttonStateFrameName,
  UiPartsSchema,
  type UiButtonState,
  type UiPartFrame,
  type UiPartsManifest,
} from './uiPartsSchema.ts';

export interface UiAtlasBundle {
  manifest: UiPartsManifest;
  atlas: SpriteAtlas | null;
  imageUrl: string | null;
}

export interface ValueBarOptions {
  label: string;
  frameName?: string;
  axis?: 'x' | 'y';
  fillInset?: { l: number; t: number; r: number; b: number };
  variant?: 'hp' | 'steel' | 'enemy' | 'xp';
  bundle?: UiAtlasBundle | null;
  reducedMotion?: () => boolean;
  testId?: string;
}

export interface ValueBarHandle {
  element: HTMLElement;
  setValue(current: number, max: number, labelText?: string): void;
  update(dt: number): void;
  dispose(): void;
}

interface NineSliceInsets {
  l: number;
  t: number;
  r: number;
  b: number;
}

interface NineSliceSpec extends NineSliceInsets {
  repeat: 'stretch' | 'repeat';
}

const DEFAULT_PARTS_URL = '/assets/ui/ui.parts.json';
const WOFF2_STYLE_ID = 'oath-woff2-fonts';
const GHOST_HOLD_SECONDS = 0.35;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function formatCssNumber(value: number): string {
  const rounded = Math.round(value * 1000) / 1000;
  return String(rounded);
}

function normalizePublicAssetUrl(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (/^(?:https?:|data:|blob:)/i.test(trimmed)) {
    return trimmed;
  }
  const withoutDot = trimmed.replace(/^\.\//, '');
  if (withoutDot.startsWith('/public/')) {
    return `/${withoutDot.slice('/public/'.length)}`;
  }
  if (withoutDot.startsWith('public/')) {
    return `/${withoutDot.slice('public/'.length)}`;
  }
  return withoutDot.startsWith('/') ? withoutDot : `/${withoutDot}`;
}

function resolveAtlasImageUrl(atlasUrl: string, imageField: string): string {
  const trimmed = imageField.trim();
  if (/^(?:https?:|data:|blob:)/i.test(trimmed)) {
    return trimmed;
  }
  if (
    trimmed.startsWith('/') ||
    trimmed.startsWith('public/') ||
    trimmed.startsWith('/public/')
  ) {
    return normalizePublicAssetUrl(trimmed);
  }
  const cleanRelative = trimmed.replace(/^\.\//, '');
  const slashIdx = atlasUrl.lastIndexOf('/');
  const baseDir = slashIdx >= 0 ? atlasUrl.slice(0, slashIdx + 1) : '/';
  return `${baseDir}${cleanRelative}`;
}

function extractAtlasImagePath(atlas: SpriteAtlas): string | null {
  const rec = atlas as unknown as Record<string, unknown>;
  if (isRecord(rec.meta) && typeof rec.meta.image === 'string' && rec.meta.image.trim().length > 0) {
    return rec.meta.image;
  }
  if (typeof rec.image === 'string' && rec.image.trim().length > 0) {
    return rec.image;
  }
  return null;
}

function parseInsets(value: unknown): NineSliceInsets | null {
  if (isFiniteNumber(value)) {
    return { l: value, t: value, r: value, b: value };
  }
  if (Array.isArray(value) && value.length === 4 && value.every(isFiniteNumber)) {
    return { t: value[0], r: value[1], b: value[2], l: value[3] };
  }
  if (!isRecord(value)) {
    return null;
  }
  if (
    isFiniteNumber(value.l) &&
    isFiniteNumber(value.t) &&
    isFiniteNumber(value.r) &&
    isFiniteNumber(value.b)
  ) {
    return { l: value.l, t: value.t, r: value.r, b: value.b };
  }
  if (
    isFiniteNumber(value.left) &&
    isFiniteNumber(value.top) &&
    isFiniteNumber(value.right) &&
    isFiniteNumber(value.bottom)
  ) {
    return { l: value.left, t: value.top, r: value.right, b: value.bottom };
  }
  return null;
}

function parseRepeatMode(source: Record<string, unknown>): 'stretch' | 'repeat' | null {
  const keys = ['repeat', 'center', 'centerMode', 'fill', 'fillMode', 'mode', 'scaleMode'];
  for (const key of keys) {
    const val = source[key];
    if (val === 'tile' || val === 'repeat') {
      return 'repeat';
    }
    if (val === 'stretch') {
      return 'stretch';
    }
  }
  if (source.tile === true) {
    return 'repeat';
  }
  if (source.tile === false) {
    return 'stretch';
  }
  return null;
}

function extractNineSlice(part: UiPartFrame): NineSliceSpec | null {
  const rec = part as unknown as Record<string, unknown>;
  const sliceKeys = ['nineSlice', 'slice', 'insets', 'border', 'ninePatch', 'margins'];

  let insets: NineSliceInsets | null = null;
  let nestedRecord: Record<string, unknown> | null = null;

  for (const key of sliceKeys) {
    if (!(key in rec)) continue;
    const parsed = parseInsets(rec[key]);
    if (parsed !== null) {
      insets = parsed;
      if (isRecord(rec[key])) {
        nestedRecord = rec[key];
      }
      break;
    }
  }

  if (insets === null) {
    insets = parseInsets(rec);
  }
  if (insets === null) {
    return null;
  }

  const repeat =
    (nestedRecord !== null ? parseRepeatMode(nestedRecord) : null) ??
    parseRepeatMode(rec) ??
    'stretch';

  return {
    l: insets.l,
    t: insets.t,
    r: insets.r,
    b: insets.b,
    repeat,
  };
}

export async function loadUiAtlasBundle(
  partsUrl: string = DEFAULT_PARTS_URL
): Promise<UiAtlasBundle> {
  const partsRes = await fetch(partsUrl);
  if (!partsRes.ok) {
    throw new Error(`Failed to load UI parts manifest (${partsRes.status}): ${partsUrl}`);
  }
  const rawParts: unknown = await partsRes.json();
  const manifest = UiPartsSchema.parse(rawParts);

  if (!manifest.atlas || manifest.atlas.trim().length === 0) {
    return { manifest, atlas: null, imageUrl: null };
  }

  const atlasUrl = normalizePublicAssetUrl(manifest.atlas);

  try {
    const atlasRes = await fetch(atlasUrl);
    if (!atlasRes.ok) {
      return { manifest, atlas: null, imageUrl: null };
    }
    const rawAtlas: unknown = await atlasRes.json();
    if (!isRecord(rawAtlas) || !isRecord(rawAtlas.frames)) {
      return { manifest, atlas: null, imageUrl: null };
    }
    const atlas = rawAtlas as unknown as SpriteAtlas;
    const imageField = extractAtlasImagePath(atlas);
    const imageUrl = imageField !== null ? resolveAtlasImageUrl(atlasUrl, imageField) : null;
    return { manifest, atlas, imageUrl };
  } catch {
    return { manifest, atlas: null, imageUrl: null };
  }
}

export function applyNineSlice(
  el: HTMLElement,
  frameName: string,
  bundle: UiAtlasBundle | null
): boolean {
  const part: UiPartFrame | undefined = bundle?.manifest.frames[frameName];
  const atlasFrames = bundle?.atlas ? (bundle.atlas.frames as unknown as Record<string, unknown>) : null;
  const hasAtlasFrame =
    atlasFrames !== null && Object.prototype.hasOwnProperty.call(atlasFrames, frameName);

  if (bundle !== null && bundle.atlas !== null && bundle.imageUrl !== null && part !== undefined && hasAtlasFrame) {
    const slice = extractNineSlice(part);
    if (slice !== null) {
      const scale =
        isFiniteNumber(bundle.manifest.scale) && bundle.manifest.scale > 0
          ? bundle.manifest.scale
          : 1;
      const invScale = 1 / scale;

      el.style.borderImageSource = `url("${bundle.imageUrl}")`;
      el.style.borderImageSlice = `${formatCssNumber(slice.t)} ${formatCssNumber(slice.r)} ${formatCssNumber(slice.b)} ${formatCssNumber(slice.l)} fill`;
      el.style.borderImageWidth = `${formatCssNumber(slice.t * invScale)}px ${formatCssNumber(slice.r * invScale)}px ${formatCssNumber(slice.b * invScale)}px ${formatCssNumber(slice.l * invScale)}px`;
      el.style.borderImageRepeat = slice.repeat;
      delete el.dataset.uiFrame;
      return true;
    }
  }

  el.style.borderImageSource = '';
  el.style.borderImageSlice = '';
  el.style.borderImageWidth = '';
  el.style.borderImageRepeat = '';
  el.dataset.uiFrame = frameName;
  return false;
}

export function applyButtonStateFrames(
  button: HTMLButtonElement,
  baseName: string,
  bundle: UiAtlasBundle | null
): () => void {
  let isHovered = false;
  let isPressed = false;
  let isFocused = button.ownerDocument?.activeElement === button;

  const resolveState = (): UiButtonState => {
    if (button.disabled) return 'disabled';
    if (isPressed) return 'pressed';
    if (isHovered) return 'hover';
    if (isFocused) return 'focus';
    return 'idle';
  };

  const syncFrame = (): void => {
    const state = resolveState();
    const frameName = buttonStateFrameName(baseName, state);
    applyNineSlice(button, frameName, bundle);
  };

  const onPointerEnter = (): void => {
    isHovered = true;
    syncFrame();
  };

  const onPointerLeave = (): void => {
    isHovered = false;
    isPressed = false;
    syncFrame();
  };

  const onPointerDown = (): void => {
    if (button.disabled) return;
    isPressed = true;
    syncFrame();
  };

  const onPointerUp = (): void => {
    if (!isPressed) return;
    isPressed = false;
    syncFrame();
  };

  const onPointerCancel = (): void => {
    if (!isPressed) return;
    isPressed = false;
    syncFrame();
  };

  const onFocus = (): void => {
    isFocused = true;
    syncFrame();
  };

  const onBlur = (): void => {
    isFocused = false;
    isPressed = false;
    syncFrame();
  };

  button.addEventListener('pointerenter', onPointerEnter);
  button.addEventListener('pointerleave', onPointerLeave);
  button.addEventListener('pointerdown', onPointerDown);
  button.addEventListener('pointerup', onPointerUp);
  button.addEventListener('pointercancel', onPointerCancel);
  button.addEventListener('focus', onFocus);
  button.addEventListener('blur', onBlur);

  let observer: MutationObserver | null = null;
  if (typeof MutationObserver !== 'undefined') {
    observer = new MutationObserver(() => {
      if (button.disabled) {
        isPressed = false;
      }
      syncFrame();
    });
    observer.observe(button, { attributes: true, attributeFilter: ['disabled'] });
  }

  syncFrame();

  return (): void => {
    button.removeEventListener('pointerenter', onPointerEnter);
    button.removeEventListener('pointerleave', onPointerLeave);
    button.removeEventListener('pointerdown', onPointerDown);
    button.removeEventListener('pointerup', onPointerUp);
    button.removeEventListener('pointercancel', onPointerCancel);
    button.removeEventListener('focus', onFocus);
    button.removeEventListener('blur', onBlur);
    observer?.disconnect();
  };
}

export function createValueBar(options: ValueBarOptions): ValueBarHandle {
  const axis: 'x' | 'y' = options.axis ?? 'x';

  const element = document.createElement('div');
  element.className = 'oath-bar';
  element.classList.add(`oath-bar--axis-${axis}`);
  if (options.variant) {
    element.classList.add(`oath-bar--${options.variant}`);
  }
  if (options.testId) {
    element.dataset.testid = options.testId;
  }
  element.setAttribute('role', 'progressbar');
  element.setAttribute('aria-label', options.label);
  element.setAttribute('aria-valuemin', '0');
  element.setAttribute('aria-valuemax', '100');
  element.setAttribute('aria-valuenow', '100');

  if (options.frameName) {
    applyNineSlice(element, options.frameName, options.bundle ?? null);
  }

  const track = document.createElement('div');
  track.className = 'oath-bar-track';
  track.style.boxSizing = 'border-box';
  track.style.display = 'grid';
  track.style.width = '100%';
  track.style.height = '100%';
  if (options.fillInset) {
    const { l, t, r, b } = options.fillInset;
    track.style.padding = `${formatCssNumber(t)}px ${formatCssNumber(r)}px ${formatCssNumber(b)}px ${formatCssNumber(l)}px`;
  }

  const ghostEl = document.createElement('div');
  ghostEl.className = 'oath-bar-ghost';
  ghostEl.style.gridArea = '1 / 1';

  const fillEl = document.createElement('div');
  fillEl.className = 'oath-bar-fill';
  fillEl.style.gridArea = '1 / 1';
  fillEl.style.position = 'relative';

  if (axis === 'y') {
    ghostEl.style.width = '100%';
    ghostEl.style.height = '100%';
    ghostEl.style.alignSelf = 'end';
    fillEl.style.width = '100%';
    fillEl.style.height = '100%';
    fillEl.style.alignSelf = 'end';
  } else {
    ghostEl.style.height = '100%';
    ghostEl.style.width = '100%';
    ghostEl.style.justifySelf = 'start';
    fillEl.style.height = '100%';
    fillEl.style.width = '100%';
    fillEl.style.justifySelf = 'start';
  }

  const capEl = document.createElement('div');
  capEl.className = 'oath-bar-cap';
  fillEl.appendChild(capEl);

  track.appendChild(ghostEl);
  track.appendChild(fillEl);

  const textEl = document.createElement('span');
  textEl.className = 'oath-bar-text';
  textEl.style.fontVariantNumeric = 'tabular-nums';
  textEl.textContent = options.label;

  element.appendChild(track);
  element.appendChild(textEl);

  let currentRatio = 1;
  let ghostRatio = 1;
  let holdTimer = 0;
  let initialized = false;
  let disposed = false;

  const applyBarRatio = (target: HTMLElement, ratio: number): void => {
    const pct = `${formatCssNumber(clamp01(ratio) * 100)}%`;
    if (axis === 'y') {
      target.style.height = pct;
    } else {
      target.style.width = pct;
    }
  };

  const syncCapVisibility = (): void => {
    capEl.style.display = currentRatio > 0 ? '' : 'none';
  };

  const setValue = (current: number, max: number, labelText?: string): void => {
    if (disposed) return;

    const safeMax = isFiniteNumber(max) && max > 0 ? max : 1;
    const safeCurrent = isFiniteNumber(current) ? current : 0;
    const nextRatio = clamp01(safeCurrent / safeMax);

    element.setAttribute('aria-valuemax', String(safeMax));
    element.setAttribute('aria-valuenow', String(Math.max(0, Math.min(safeMax, safeCurrent))));

    if (labelText !== undefined) {
      textEl.textContent = labelText;
    } else {
      const valueText = `${Math.round(safeCurrent)}/${Math.round(safeMax)}`;
      textEl.textContent = options.label.length > 0 ? `${options.label} ${valueText}` : valueText;
    }

    const reduced = options.reducedMotion?.() === true;
    if (!initialized || reduced || nextRatio >= ghostRatio) {
      ghostRatio = nextRatio;
      holdTimer = 0;
    } else if (nextRatio < currentRatio) {
      holdTimer = GHOST_HOLD_SECONDS;
    }

    currentRatio = nextRatio;
    initialized = true;

    applyBarRatio(fillEl, currentRatio);
    applyBarRatio(ghostEl, ghostRatio);
    syncCapVisibility();
  };

  const update = (dt: number): void => {
    if (disposed || !isFiniteNumber(dt) || dt <= 0) return;

    if (options.reducedMotion?.() === true) {
      if (ghostRatio !== currentRatio) {
        ghostRatio = currentRatio;
        holdTimer = 0;
        applyBarRatio(ghostEl, ghostRatio);
      }
      return;
    }

    if (ghostRatio <= currentRatio) {
      if (ghostRatio !== currentRatio) {
        ghostRatio = currentRatio;
        applyBarRatio(ghostEl, ghostRatio);
      }
      holdTimer = 0;
      return;
    }

    let remainingDt = dt;
    if (holdTimer > 0) {
      if (remainingDt <= holdTimer) {
        holdTimer -= remainingDt;
        return;
      }
      remainingDt -= holdTimer;
      holdTimer = 0;
    }

    const diff = ghostRatio - currentRatio;
    const step = Math.max(diff * (1 - Math.exp(-6 * remainingDt)), 0.35 * remainingDt);
    ghostRatio = Math.max(currentRatio, ghostRatio - step);
    if (ghostRatio - currentRatio < 0.001) {
      ghostRatio = currentRatio;
    }
    applyBarRatio(ghostEl, ghostRatio);
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    element.remove();
  };

  return {
    element,
    setValue,
    update,
    dispose,
  };
}

export function registerWoff2Fonts(
  fonts: ReadonlyArray<{ family: string; file: string; weight?: string }>
): void {
  if (typeof document === 'undefined' || !document.head) {
    return;
  }

  let styleEl = document.getElementById(WOFF2_STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = WOFF2_STYLE_ID;
    document.head.appendChild(styleEl);
  }

  const rules = fonts.map((font) => {
    const safeFamily = font.family.replace(/["\\]/g, '\\$&');
    const cleanFile = font.file.trim().replace(/^\/+/, '').replace(/["\\]/g, '\\$&');
    const weight = font.weight ?? '400';
    return (
      `@font-face {\n` +
      `  font-family: "${safeFamily}";\n` +
      `  src: url("/assets/fonts/${cleanFile}") format("woff2");\n` +
      `  font-weight: ${weight};\n` +
      `  font-style: normal;\n` +
      `  font-display: swap;\n` +
      `}`
    );
  });

  styleEl.textContent = rules.join('\n');
}
