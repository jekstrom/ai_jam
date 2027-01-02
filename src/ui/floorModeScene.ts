/**
 * Diegetic Floor Mode Scene — Integrates directly into the live WebGL2 Dark Forest Pathway:
 * - Crude weathered grave marker centered on the muddy road with the fallen host's name chiseled into the stone
 * - Pip the Sword planted beside the grave with dynamic physical Death Notches carved into the blade
 * - Candidate adventurers walking in from the left and settling into their live idle poses facing the grave
 * - Hover silhouette outline + diegetic parchment inspection tooltip modal
 * - Compact right-hand Absorbed Traits reliquary panel (zero overlap, zero emojis)
 */
import type { SpriteAtlas } from '../assets/schemas.ts';
import { ClipSchema } from '../anim/clipSchema.ts';
import { RigPlayer } from '../anim/player.ts';
import { CanvasRigRenderer } from '../anim/canvasRigRenderer.ts';
import { RigSchema } from '../anim/rigSchema.ts';
import { compileClip, compileRig, type CompiledClip, type CompiledRig } from '../anim/solver.ts';
import {
  drawSpriteSheetCharacterTo2D,
  hasSpriteSheetClip,
  preloadSpriteSheetCharacter,
} from '../anim/spriteSheetPlayer.ts';
import type { FloorModeCandidate, FloorRunProgress } from '../systems/floorProgression.ts';

import thiefRigJson from '../../content/rigs/thief.rig.json';
import rangerRigJson from '../../content/rigs/ranger.rig.json';
import thiefIdle from '../../content/anims/thief/idle.anim.json';
import rangerIdle from '../../content/anims/ranger/idle.anim.json';
import thiefAtlasJson from '../../public/assets/art/thief/thief_atlas.json';
import rangerAtlasJson from '../../public/assets/art/ranger/ranger_atlas.json';

function assetUrl(relPath: string): string {
  const base = import.meta.env.BASE_URL || './';
  const prefix = base.endsWith('/') ? base : `${base}/`;
  return `${prefix}${relPath}`;
}

interface RigBundle {
  rig: CompiledRig;
  clips: CompiledClip[];
  atlas: SpriteAtlas;
  imageUrl: string;
  renderer?: CanvasRigRenderer;
}

const RIG_CACHE = new Map<'thief' | 'ranger', RigBundle>();
const IMG_CACHE = new Map<string, HTMLImageElement>();

function getImage(url: string): HTMLImageElement {
  const existing = IMG_CACHE.get(url);
  if (existing) return existing;
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  IMG_CACHE.set(url, img);
  return img;
}

function getRigBundle(id: 'thief' | 'ranger'): RigBundle {
  const cached = RIG_CACHE.get(id);
  if (cached) return cached;
  const rawRig = id === 'thief' ? thiefRigJson : rangerRigJson;
  const rawClip = id === 'thief' ? thiefIdle : rangerIdle;
  const rawAtlas = (id === 'thief' ? thiefAtlasJson : rangerAtlasJson) as unknown as SpriteAtlas;
  const imageRel = id === 'thief' ? 'assets/art/thief/thief_atlas.png' : 'assets/art/ranger/ranger_atlas.png';
  const rigDef = RigSchema.parse(rawRig);
  const rig = compileRig(rigDef);
  const clips = [compileClip(ClipSchema.parse(rawClip), rigDef, rig)];
  const bundle: RigBundle = { rig, clips, atlas: rawAtlas, imageUrl: assetUrl(imageRel) };
  RIG_CACHE.set(id, bundle);
  return bundle;
}

interface CandidateSlot {
  cand: FloorModeCandidate;
  startNormX: number;
  targetNormX: number;
  currentNormX: number;
  normY: number;
  walkDelay: number;
  walkDuration: number;
  arrived: boolean;
  phaseOffset: number;
  rigPlayer: RigPlayer | null;
  rigBundle: RigBundle | null;
  hitButton: HTMLButtonElement;
  screenBox: { x: number; y: number; w: number; h: number };
}

/**
 * Dynamically carves `notchCount` physical jagged V-notches into a copy of Pip's blade art,
 * with dark iron bevels, chipped steel rim highlights, and faint crimson soul-glint.
 */
function buildNotchedSwordCanvas(
  swordImg: HTMLImageElement,
  notchCount: number,
): HTMLCanvasElement {
  const w = swordImg.naturalWidth || 170;
  const h = swordImg.naturalHeight || 520;
  const off = document.createElement('canvas');
  off.width = w;
  off.height = h;
  const ctx = off.getContext('2d');
  if (!ctx) return off;

  ctx.drawImage(swordImg, 0, 0, w, h);
  const count = Math.max(0, Math.min(18, Math.round(notchCount)));
  if (count === 0) return off;

  const imgData = ctx.getImageData(0, 0, w, h).data;
  const bladeEdges = (rowY: number): { left: number; right: number } | null => {
    const y = Math.max(0, Math.min(h - 1, Math.round(rowY)));
    let left = -1;
    let right = -1;
    const rowOff = y * w * 4;
    for (let x = 0; x < w; x += 1) {
      if (imgData[rowOff + x * 4 + 3] > 60) {
        if (left === -1) left = x;
        right = x;
      }
    }
    if (left === -1 || right - left < 8) return null;
    return { left, right };
  };

  const bladeTop = h * 0.36;
  const bladeBot = h * 0.80;
  const notches: Array<{ x: number; y: number; side: -1 | 1; depth: number; halfH: number }> = [];

  for (let i = 0; i < count; i += 1) {
    const frac = count === 1 ? 0.42 : (i + 0.5) / count;
    const ny = bladeTop + frac * (bladeBot - bladeTop);
    const edges = bladeEdges(ny);
    if (!edges) continue;
    const side: -1 | 1 = i % 2 === 0 ? -1 : 1;
    const bladeW = edges.right - edges.left;
    const depth = Math.max(7, Math.min(15, bladeW * 0.28 + (i % 3) * 1.6));
    const halfH = Math.max(4.5, Math.min(8.5, depth * 0.62));
    const edgeX = side === -1 ? edges.left : edges.right;
    notches.push({ x: edgeX, y: ny, side, depth, halfH });
  }

  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = '#000';
  for (const n of notches) {
    const inward = -n.side;
    ctx.beginPath();
    ctx.moveTo(n.x - inward * 3, n.y - n.halfH * 1.15);
    ctx.lineTo(n.x + inward * (n.depth * 0.65), n.y - n.halfH * 0.22);
    ctx.lineTo(n.x + inward * n.depth, n.y + n.halfH * 0.08);
    ctx.lineTo(n.x + inward * (n.depth * 0.55), n.y + n.halfH * 0.42);
    ctx.lineTo(n.x - inward * 3, n.y + n.halfH * 1.15);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  ctx.save();
  ctx.globalCompositeOperation = 'source-atop';
  for (const n of notches) {
    const inward = -n.side;
    const tipX = n.x + inward * n.depth;
    const tipY = n.y + n.halfH * 0.08;

    const glow = ctx.createRadialGradient(tipX, tipY, 1, tipX, tipY, n.depth * 1.35);
    glow.addColorStop(0, 'rgba(215, 58, 66, 0.72)');
    glow.addColorStop(0.55, 'rgba(85, 18, 22, 0.42)');
    glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(tipX, tipY, n.depth * 1.35, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = 'rgba(18, 14, 16, 0.92)';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(n.x, n.y - n.halfH * 1.05);
    ctx.lineTo(tipX, tipY);
    ctx.lineTo(n.x, n.y + n.halfH * 1.05);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(235, 228, 214, 0.85)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(tipX, tipY + 1.2);
    ctx.lineTo(n.x + inward * 1.5, n.y + n.halfH * 1.08);
    ctx.stroke();
  }
  ctx.restore();

  return off;
}

/**
 * Composites the weathered gravestone into an offscreen buffer with:
 * - Moonlit dark-forest atmospheric grading so it blends naturally with the clearing
 * - The fallen host's name chiseled directly into the stone grain via multiply + subtle stone bevel
 */
function buildInscribedGraveCanvas(
  graveImg: HTMLImageElement,
  fallenName: string,
): HTMLCanvasElement {
  const w = graveImg.naturalWidth || 432;
  const h = graveImg.naturalHeight || 560;
  const off = document.createElement('canvas');
  off.width = w;
  off.height = h;
  const ctx = off.getContext('2d');
  if (!ctx) return off;

  ctx.drawImage(graveImg, 0, 0, w, h);

  // Subtle moonlit dark-forest tint so the limestone sits naturally in the night woods
  ctx.save();
  ctx.globalCompositeOperation = 'source-atop';
  const nightWash = ctx.createLinearGradient(0, 0, 0, h);
  nightWash.addColorStop(0, 'rgba(24, 38, 56, 0.34)');
  nightWash.addColorStop(0.68, 'rgba(18, 26, 36, 0.42)');
  nightWash.addColorStop(1, 'rgba(8, 11, 14, 0.68)');
  ctx.fillStyle = nightWash;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();

  // Chiseled name blended directly into the limestone face (multiply groove + faint catch-light)
  const words = fallenName.trim().toUpperCase().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  if (words.length <= 1) {
    lines.push(words[0] ?? 'UNNAMED');
  } else {
    const mid = Math.ceil(words.length / 2);
    lines.push(words.slice(0, mid).join(' '));
    lines.push(words.slice(mid).join(' '));
  }

  ctx.save();
  ctx.translate(w * 0.47, h * 0.41);
  ctx.rotate(-0.045);
  ctx.transform(1, -0.02, -0.04, 1, 0, 0); // subtle 3/4 stone plane perspective
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const maxW = w * 0.40;
  const fontSize = Math.round(w * 0.088);
  ctx.font = `700 ${fontSize}px "Bebas Neue", Georgia, serif`;

  lines.forEach((line, idx) => {
    const ly = (idx - (lines.length - 1) * 0.5) * (fontSize * 1.12);
    // Faint moonlit lower bevel catch-light
    ctx.globalCompositeOperation = 'screen';
    ctx.fillStyle = 'rgba(155, 168, 178, 0.22)';
    ctx.fillText(line, 1.4, ly + 1.5, maxW);
    // Weathered carved groove blended into the stone texture
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = 'rgba(32, 26, 20, 0.78)';
    ctx.fillText(line, 0, ly, maxW);
    ctx.fillStyle = 'rgba(18, 14, 10, 0.45)';
    ctx.fillText(line, -0.5, ly - 0.5, maxW);
  });
  ctx.restore();

  return off;
}

export class FloorModeScene {
  readonly root: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly scratchCanvas: HTMLCanvasElement;
  private readonly scratchCtx: CanvasRenderingContext2D | null;
  private readonly outlineCanvas: HTMLCanvasElement;
  private readonly outlineCtx: CanvasRenderingContext2D | null;
  private readonly tooltipEl: HTMLDivElement;
  private readonly slots: CandidateSlot[] = [];
  private readonly graveImg: HTMLImageElement;
  private readonly swordImg: HTMLImageElement;
  private inscribedGrave: HTMLCanvasElement | null = null;
  private inscribedNameKey = '';
  private notchedSword: HTMLCanvasElement | null = null;
  private notchedSwordCount = -1;
  private readonly fp: FloorRunProgress;
  private readonly onPick: (cand: FloorModeCandidate) => void;
  private hoveredIndex = -1;
  private rafId = 0;
  private lastTs = 0;
  private elapsed = 0;
  private disposed = false;

  constructor(
    fp: FloorRunProgress,
    onPick: (cand: FloorModeCandidate) => void,
  ) {
    this.fp = fp;
    this.onPick = onPick;

    preloadSpriteSheetCharacter('warrior');
    preloadSpriteSheetCharacter('sorceress');
    this.graveImg = getImage(assetUrl('assets/ui/floor_gravestone.png'));
    this.swordImg = getImage(assetUrl('assets/ui/pip_title_sword.png'));

    this.root = document.createElement('section') as unknown as HTMLDivElement;
    this.root.className = 'floor-mode-diegetic';
    this.root.dataset.testid = 'floor-mode-screen';

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'floor-mode-canvas';
    this.ctx = this.canvas.getContext('2d');

    this.scratchCanvas = document.createElement('canvas');
    this.scratchCanvas.width = 440;
    this.scratchCanvas.height = 480;
    this.scratchCtx = this.scratchCanvas.getContext('2d');

    this.outlineCanvas = document.createElement('canvas');
    this.outlineCanvas.width = 440;
    this.outlineCanvas.height = 480;
    this.outlineCtx = this.outlineCanvas.getContext('2d');

    const hitLayer = document.createElement('div');
    hitLayer.className = 'floor-mode-hit-layer';

    // Adventurers walk in from offscreen left and halt on the left side of the clearing,
    // facing RIGHT toward the centered grave marker & Pip!
    const cands = fp.floorModeCandidates;
    const count = cands.length;
    for (let i = 0; i < count; i += 1) {
      const cand = cands[i];
      // Generous horizontal spacing so each vessel has a clean, non-overlapping silhouette
      const spanMin = count >= 4 ? 0.08 : 0.10;
      const spanMax = count >= 4 ? 0.40 : 0.39;
      const frac = count === 1 ? 0.5 : i / (count - 1);
      const targetNormX = spanMax - frac * (spanMax - spanMin); // index 0 leads in furthest right
      const normY = 0.655 + (i % 2 === 0 ? 0.02 : -0.01);

      let rigPlayer: RigPlayer | null = null;
      let rigBundle: RigBundle | null = null;
      if (!hasSpriteSheetClip(cand.classId, 'idle')) {
        const rigId = cand.classId === 'thief' ? 'thief' : 'ranger';
        rigBundle = getRigBundle(rigId);
        getImage(rigBundle.imageUrl);
        rigPlayer = new RigPlayer(rigBundle.rig, rigBundle.clips);
        rigPlayer.play('idle', 0);
      }

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'floor-mode-char-hit';
      btn.dataset.testid = `floor-mode-pick-${cand.classId}`;
      btn.setAttribute(
        'aria-label',
        `${cand.name}, ${cand.classId} Level ${cand.level}, ${cand.maxHp} HP. Click to claim vessel.`,
      );
      const slotIdx = i;
      btn.addEventListener('pointerenter', () => this.setHovered(slotIdx));
      btn.addEventListener('pointerleave', () => {
        if (this.hoveredIndex === slotIdx) this.setHovered(-1);
      });
      btn.addEventListener('focus', () => this.setHovered(slotIdx));
      btn.addEventListener('blur', () => {
        if (this.hoveredIndex === slotIdx) this.setHovered(-1);
      });
      btn.addEventListener('click', () => {
        if (this.disposed) return;
        this.onPick(cand);
      });
      hitLayer.appendChild(btn);

      this.slots.push({
        cand,
        startNormX: -0.10 - i * 0.08,
        targetNormX,
        currentNormX: -0.10 - i * 0.08,
        normY,
        walkDelay: i * 0.22,
        walkDuration: 1.45 + (1 - frac) * 0.45,
        arrived: false,
        phaseOffset: i * 0.43,
        rigPlayer,
        rigBundle,
        hitButton: btn,
        screenBox: { x: 0, y: 0, w: 120, h: 240 },
      });
    }

    this.tooltipEl = document.createElement('div');
    this.tooltipEl.className = 'floor-mode-tooltip';
    this.tooltipEl.hidden = true;
    this.tooltipEl.setAttribute('role', 'tooltip');

    const traitsPanel = this.buildAbsorbedTraitsPanel();

    const whisper = document.createElement('div');
    whisper.className = 'floor-mode-whisper';
    whisper.textContent = 'Strangers walk up to the fresh grave. Select a vessel to claim your next host.';

    this.root.append(this.canvas, hitLayer, this.tooltipEl, traitsPanel, whisper);

    this.lastTs = performance.now();
    this.rafId = requestAnimationFrame(this.tick);
  }

  private buildAbsorbedTraitsPanel(): HTMLElement {
    const aside = document.createElement('aside');
    aside.className = 'floor-mode-traits-panel';
    aside.dataset.testid = 'floor-mode-absorbed-traits';

    const header = document.createElement('div');
    header.className = 'floor-mode-traits-head';

    const heading = document.createElement('h3');
    heading.className = 'floor-mode-traits-title';
    heading.textContent = 'Absorbed Traits';

    const notches = document.createElement('span');
    notches.className = 'floor-mode-notches-count';
    notches.textContent =
      this.fp.deathNotches === 1
        ? '1 Notch Carved'
        : `${this.fp.deathNotches} Notches Carved`;

    header.append(heading, notches);
    aside.appendChild(header);

    const list = document.createElement('div');
    list.className = 'floor-mode-traits-list';

    if (this.fp.ghostTraits.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'floor-mode-traits-empty';
      empty.textContent = 'No fallen echoes bound to the steel yet.';
      list.appendChild(empty);
    } else {
      const ordered = [...this.fp.ghostTraits].reverse();
      for (let i = 0; i < ordered.length; i += 1) {
        const t = ordered[i];
        const isLatest = i === 0 && t === this.fp.lastFallenTrait;
        const item = document.createElement('article');
        item.className = `floor-mode-trait-entry${isLatest ? ' floor-mode-trait-entry--latest' : ''}`;

        const topRow = document.createElement('div');
        topRow.className = 'floor-mode-trait-top';

        const nameEl = document.createElement('span');
        nameEl.className = 'floor-mode-trait-name';
        nameEl.textContent = t.name;

        const tierEl = document.createElement('span');
        tierEl.className = 'floor-mode-trait-tier';
        tierEl.textContent = `${t.tier.toUpperCase()} ×${t.stacks}`;

        topRow.append(nameEl, tierEl);

        const sourceEl = document.createElement('div');
        sourceEl.className = 'floor-mode-trait-source';
        const clsLabel = t.sourceClassId.charAt(0).toUpperCase() + t.sourceClassId.slice(1);
        sourceEl.textContent = `Absorbed from ${t.sourceHostName} (${clsLabel}, Lv.${t.sourceLevel})`;

        const descEl = document.createElement('div');
        descEl.className = 'floor-mode-trait-desc';
        descEl.textContent = t.summary;

        item.append(topRow, sourceEl, descEl);
        list.appendChild(item);
      }
    }

    aside.appendChild(list);
    return aside;
  }

  private setHovered(index: number): void {
    this.hoveredIndex = index;
    if (index < 0 || index >= this.slots.length) {
      this.tooltipEl.hidden = true;
      return;
    }
    const slot = this.slots[index];
    const cand = slot.cand;
    const clsName = cand.classId.charAt(0).toUpperCase() + cand.classId.slice(1);

    this.tooltipEl.innerHTML =
      `<div class="floor-mode-tip-header">` +
      `  <span class="floor-mode-tip-name">${cand.name}</span>` +
      `  <span class="floor-mode-tip-class">${clsName} · Lv.${cand.level}</span>` +
      `</div>` +
      `<div class="floor-mode-tip-stats">` +
      `  <div class="floor-mode-tip-stat"><span>Vitality</span><strong>${cand.maxHp} HP</strong></div>` +
      `  <div class="floor-mode-tip-stat"><span>Ego</span><strong>${cand.ego}</strong></div>` +
      `  <div class="floor-mode-tip-stat"><span>Drive</span><strong>${cand.driveLabel}</strong></div>` +
      `</div>` +
      `<div class="floor-mode-tip-trait">` +
      `  <span class="floor-mode-tip-trait-lbl">Echo if Lost</span>` +
      `  <p>${cand.ghostPreview}</p>` +
      `</div>` +
      `<div class="floor-mode-tip-cta">Click vessel to bind Pip</div>`;
    this.tooltipEl.hidden = false;
    this.positionTooltip(slot);
  }

  private positionTooltip(slot: CandidateSlot): void {
    const rect = this.root.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    // Measure actual rendered tooltip size so it never clips off-screen
    const tipW = this.tooltipEl.offsetWidth || 258;
    const tipH = this.tooltipEl.offsetHeight || 220;
    const centerX = slot.screenBox.x + slot.screenBox.w * 0.5;
    let left = centerX - tipW * 0.5;

    // Prefer placing the tooltip cleanly BELOW the hovered character in the open foreground dirt
    let top = slot.screenBox.y + slot.screenBox.h + 12;
    if (top + tipH > rect.height - 14) {
      // Otherwise place cleanly above the character (clamped inside top margin)
      top = slot.screenBox.y - tipH - 12;
    }
    top = Math.max(14, Math.min(rect.height - tipH - 14, top));

    // Keep clear of the right-hand Absorbed Traits panel
    const maxLeft = Math.max(14, rect.width - 295 - tipW);
    left = Math.max(14, Math.min(maxLeft, left));
    this.tooltipEl.style.left = `${Math.round(left)}px`;
    this.tooltipEl.style.top = `${Math.round(top)}px`;
  }

  private tick = (now: number): void => {
    if (this.disposed) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTs) / 1000));
    this.lastTs = now;
    this.elapsed += dt;

    for (const slot of this.slots) {
      const tWalk = Math.max(0, Math.min(1, (this.elapsed - slot.walkDelay) / slot.walkDuration));
      // Smooth ease-out stride from offscreen left up to the grave
      const eased = 1 - Math.pow(1 - tWalk, 2.2);
      slot.currentNormX = slot.startNormX + (slot.targetNormX - slot.startNormX) * eased;
      slot.arrived = tWalk >= 0.995;
      if (slot.rigPlayer) {
        slot.rigPlayer.update(dt);
      }
    }

    this.renderFrame();
    this.rafId = requestAnimationFrame(this.tick);
  };

  private renderFrame(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const rect = this.root.getBoundingClientRect();
    const cssW = Math.max(320, Math.round(rect.width));
    const cssH = Math.max(240, Math.round(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH);

    // Subtle moonlit edge vignette only (leaves the live WebGL2 dark forest road fully visible!)
    const vig = ctx.createRadialGradient(
      cssW * 0.50, cssH * 0.54, cssH * 0.20,
      cssW * 0.50, cssH * 0.54, cssW * 0.72,
    );
    vig.addColorStop(0, 'rgba(6, 10, 14, 0.05)');
    vig.addColorStop(0.68, 'rgba(5, 8, 12, 0.34)');
    vig.addColorStop(1, 'rgba(3, 4, 7, 0.68)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, cssW, cssH);

    // Center of the muddy forest path (matches CombatStage ground line naturally)
    const groundY = cssH * 0.665;
    const graveH = Math.max(150, Math.min(245, cssH * 0.33));
    const graveX = cssW * 0.535;
    const graveBaseY = groundY + 14;

    // 1. Soft grounded shadow beneath the centered grave & Pip
    ctx.save();
    const shGrad = ctx.createRadialGradient(graveX + 34, graveBaseY + 2, 10, graveX + 34, graveBaseY + 2, graveH * 0.72);
    shGrad.addColorStop(0, 'rgba(0, 0, 0, 0.72)');
    shGrad.addColorStop(0.65, 'rgba(0, 0, 0, 0.38)');
    shGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = shGrad;
    ctx.beginPath();
    ctx.ellipse(graveX + 34, graveBaseY + 2, graveH * 0.72, graveH * 0.12, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 2. Crude weathered grave marker in the center with chiseled fallen host name
    if (this.graveImg.complete && this.graveImg.naturalWidth > 0) {
      const fallenName = this.fp.lastFallenHostName ?? 'FALLEN VESSEL';
      if (!this.inscribedGrave || this.inscribedNameKey !== fallenName) {
        this.inscribedGrave = buildInscribedGraveCanvas(this.graveImg, fallenName);
        this.inscribedNameKey = fallenName;
      }
      const aspect = this.inscribedGrave.width / this.inscribedGrave.height;
      const graveW = graveH * aspect;
      ctx.drawImage(this.inscribedGrave, graveX - graveW * 0.5, graveBaseY - graveH, graveW, graveH);
    }

    // 3. Pip the Sword planted in the earth right beside the grave with dynamic Death Notches
    const swordX = graveX + graveH * 0.44;
    const swordBaseY = graveBaseY + 6;
    const swordH = graveH * 1.04;

    const pulse = 0.5 + 0.5 * Math.sin(this.elapsed * 2.5);
    const aura = ctx.createRadialGradient(
      swordX, swordBaseY - swordH * 0.45, 5,
      swordX, swordBaseY - swordH * 0.45, swordH * 0.48,
    );
    aura.addColorStop(0, `rgba(92, 232, 152, ${0.16 + pulse * 0.09})`);
    aura.addColorStop(0.55, `rgba(148, 86, 238, ${0.07 + pulse * 0.04})`);
    aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(swordX, swordBaseY - swordH * 0.45, swordH * 0.48, 0, Math.PI * 2);
    ctx.fill();

    if (this.swordImg.complete && this.swordImg.naturalWidth > 0) {
      if (!this.notchedSword || this.notchedSwordCount !== this.fp.deathNotches) {
        this.notchedSword = buildNotchedSwordCanvas(this.swordImg, this.fp.deathNotches);
        this.notchedSwordCount = this.fp.deathNotches;
      }
      const sAspect = this.swordImg.naturalWidth / this.swordImg.naturalHeight;
      const swordW = swordH * sAspect;
      ctx.save();
      ctx.translate(swordX, swordBaseY);
      ctx.rotate(0.13);
      ctx.drawImage(this.notchedSword, -swordW * 0.5, -swordH * 0.90, swordW, swordH);
      ctx.restore();

      // Soft disturbed mud mound around embedded tip
      ctx.save();
      const mudGrad = ctx.createRadialGradient(swordX - 2, swordBaseY + 2, 2, swordX - 2, swordBaseY + 2, 22);
      mudGrad.addColorStop(0, 'rgba(14, 12, 10, 0.95)');
      mudGrad.addColorStop(0.75, 'rgba(14, 12, 10, 0.65)');
      mudGrad.addColorStop(1, 'rgba(14, 12, 10, 0)');
      ctx.fillStyle = mudGrad;
      ctx.beginPath();
      ctx.ellipse(swordX - 2, swordBaseY + 2, 24, 7, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 4. Adventurers walking in from the left, then idling facing RIGHT toward the grave & Pip
    const targetIdleH = Math.max(185, Math.min(285, cssH * 0.39));
    // Draw back-to-front by Y so closer characters overlap cleanly
    const drawOrder = this.slots.map((_, idx) => idx).sort((a, b) => this.slots[a].normY - this.slots[b].normY);

    for (const i of drawOrder) {
      const slot = this.slots[i];
      const isHovered = this.hoveredIndex === i;
      const cx = cssW * slot.currentNormX;
      const walkBob = slot.arrived ? 0 : Math.abs(Math.sin((this.elapsed + slot.phaseOffset) * 9.5)) * 4;
      const cy = cssH * slot.normY - walkBob;
      const charH = targetIdleH * (isHovered ? 1.03 : 1.0);

      // Ground shadow + hover selection glow ring
      ctx.save();
      const shadowY = cssH * slot.normY + 4;
      if (isHovered) {
        const ringGrad = ctx.createRadialGradient(cx, shadowY, 6, cx, shadowY, charH * 0.32);
        ringGrad.addColorStop(0, 'rgba(240, 198, 108, 0.44)');
        ringGrad.addColorStop(0.65, 'rgba(104, 232, 160, 0.22)');
        ringGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = ringGrad;
        ctx.beginPath();
        ctx.ellipse(cx, shadowY, charH * 0.32, charH * 0.075, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(0, 0, 0, 0.54)';
      ctx.beginPath();
      ctx.ellipse(cx, shadowY, charH * 0.23, charH * 0.052, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      const tightBox = this.drawAnimatedCandidate(ctx, slot, cx, cy, charH, cssH, isHovered);
      if (tightBox) {
        slot.screenBox = tightBox;
      } else {
        const boxW = Math.round(charH * 0.44);
        const boxH = Math.round(charH * 0.98);
        slot.screenBox = {
          x: Math.round(cx - boxW * 0.5),
          y: Math.round(cssH * slot.normY - boxH + 8),
          w: boxW,
          h: boxH,
        };
      }
      slot.hitButton.style.left = `${slot.screenBox.x}px`;
      slot.hitButton.style.top = `${slot.screenBox.y}px`;
      slot.hitButton.style.width = `${slot.screenBox.w}px`;
      slot.hitButton.style.height = `${slot.screenBox.h}px`;
      if (isHovered) {
        this.positionTooltip(slot);
      }
    }

    ctx.restore();
  }

  private drawAnimatedCandidate(
    ctx: CanvasRenderingContext2D,
    slot: CandidateSlot,
    cx: number,
    cy: number,
    charH: number,
    cssH: number,
    isHovered: boolean,
  ): { x: number; y: number; w: number; h: number } | null {
    const sCtx = this.scratchCtx;
    const oCtx = this.outlineCtx;
    if (!sCtx || !oCtx) return null;

    const sw = this.scratchCanvas.width;
    const sh = this.scratchCanvas.height;
    const anchorX = sw * 0.5;
    const anchorY = sh - 24;

    sCtx.clearRect(0, 0, sw, sh);

    const cls = slot.cand.classId;
    const desiredClip = slot.arrived ? 'idle' : 'walk';
    let drawn = false;
    if (cls === 'warrior' || cls === 'sorceress') {
      const clipToPlay = hasSpriteSheetClip(cls, desiredClip) ? desiredClip : 'idle';
      drawn = drawSpriteSheetCharacterTo2D(
        sCtx,
        cls,
        clipToPlay,
        this.elapsed + slot.phaseOffset,
        anchorX,
        anchorY,
        charH,
        false, // face RIGHT toward the centered grave & Pip!
        false,
      );
    }
    if (!drawn && slot.rigPlayer && slot.rigBundle) {
      const atlasImg = getImage(slot.rigBundle.imageUrl);
      if (atlasImg.complete && atlasImg.naturalWidth > 0) {
        slot.rigBundle.renderer ??= new CanvasRigRenderer(
          slot.rigBundle.rig,
          slot.rigBundle.atlas,
          atlasImg,
        );
        // Match CombatStage's exact skeletal rig scalePx ((cssH / 720) * 0.44)
        const rigScale = (cssH / 720) * 0.44 * (isHovered ? 1.03 : 1.0);
        slot.rigBundle.renderer.drawAt(sCtx, slot.rigPlayer.pose, anchorX, anchorY, rigScale, false, 1);
      }
    }

    const destX = cx - anchorX;
    const destY = cy - anchorY;

    // Measure exact rendered alpha silhouette bounds (subsampled by 6px for <0.05ms cost)
    const imgData = sCtx.getImageData(0, 0, sw, sh).data;
    let minX = sw;
    let minY = sh;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < sh; y += 6) {
      const rowOff = y * sw * 4;
      for (let x = 0; x < sw; x += 6) {
        if (imgData[rowOff + x * 4 + 3] > 28) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (isHovered) {
      oCtx.clearRect(0, 0, sw, sh);
      oCtx.globalCompositeOperation = 'source-over';
      oCtx.drawImage(this.scratchCanvas, 0, 0);
      oCtx.globalCompositeOperation = 'source-in';
      oCtx.fillStyle = '#f4cf7a';
      oCtx.fillRect(0, 0, sw, sh);
      oCtx.globalCompositeOperation = 'source-over';

      ctx.save();
      ctx.shadowColor = 'rgba(244, 207, 122, 0.85)';
      ctx.shadowBlur = 10;
      const offsets: ReadonlyArray<[number, number]> = [
        [-2.5, 0], [2.5, 0], [0, -2.5], [0, 2.5],
        [-2, -2], [2, -2], [-2, 2], [2, 2],
      ];
      for (const [ox, oy] of offsets) {
        ctx.drawImage(this.outlineCanvas, destX + ox, destY + oy);
      }
      ctx.restore();
    }

    ctx.save();
    if (!isHovered && this.hoveredIndex !== -1) {
      ctx.globalAlpha = 0.80;
    }
    ctx.drawImage(this.scratchCanvas, destX, destY);
    ctx.restore();

    if (maxX <= minX || maxY <= minY) return null;
    const pad = 6;
    return {
      x: Math.round(destX + minX - pad),
      y: Math.round(destY + minY - pad),
      w: Math.round(maxX - minX + pad * 2),
      h: Math.round(maxY - minY + pad * 2),
    };
  }

  dispose(): void {
    this.disposed = true;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.root.remove();
  }
}
