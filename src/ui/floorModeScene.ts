/**
 * Diegetic Floor Mode Scene — Crude Grave Marker, Notched Pip Blade,
 * Live Animated Idle Host Candidates with Hover Silhouette Outline + Diegetic Tooltip,
 * and Right-Hand Absorbed Traits Reliquary Panel (zero emojis).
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
  normX: number;
  normY: number;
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

  // Read alpha bounds along the blade (y from ~36% to ~84% of the upright sword image)
  // so every notch lands right on the actual steel edge regardless of blade width!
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

  // 1. Physically carve jagged V-notches out of the blade silhouette
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = '#000';
  for (const n of notches) {
    const inward = -n.side; // left edge cuts right (+1); right edge cuts left (-1)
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

  // 2. Paint chipped steel bevel + dark iron shadow + subtle crimson soul-notch glow along each cut
  ctx.save();
  ctx.globalCompositeOperation = 'source-atop';
  for (const n of notches) {
    const inward = -n.side;
    const tipX = n.x + inward * n.depth;
    const tipY = n.y + n.halfH * 0.08;

    // Crimson soul-scar rim
    const glow = ctx.createRadialGradient(tipX, tipY, 1, tipX, tipY, n.depth * 1.35);
    glow.addColorStop(0, 'rgba(215, 58, 66, 0.72)');
    glow.addColorStop(0.55, 'rgba(85, 18, 22, 0.42)');
    glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(tipX, tipY, n.depth * 1.35, 0, Math.PI * 2);
    ctx.fill();

    // Dark iron bevel line
    ctx.strokeStyle = 'rgba(18, 14, 16, 0.92)';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(n.x, n.y - n.halfH * 1.05);
    ctx.lineTo(tipX, tipY);
    ctx.lineTo(n.x, n.y + n.halfH * 1.05);
    ctx.stroke();

    // Bright chipped steel highlight on lower bevel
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

/** Draws weathered chiseled lettering directly onto the stone face of the grave marker. */
function drawCarvedGraveInscription(
  ctx: CanvasRenderingContext2D,
  name: string,
  roomIndex: number,
  floorNum: number,
  cx: number,
  cy: number,
  maxWidth: number,
): void {
  const words = name.trim().toUpperCase().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  if (words.length <= 1) {
    lines.push(words[0] ?? 'UNNAMED');
  } else {
    // Split cleanly onto 2 carved lines (first name / surname)
    const mid = Math.ceil(words.length / 2);
    lines.push(words.slice(0, mid).join(' '));
    lines.push(words.slice(mid).join(' '));
  }

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-0.025);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const baseFontSize = Math.max(13, Math.min(20, maxWidth * 0.145));
  ctx.font = `700 ${baseFontSize}px "Bebas Neue", Georgia, serif`;

  // Subtle chiseled horizontal scratch above & below name
  const ruleW = Math.min(maxWidth * 0.62, 74);
  const totalH = lines.length * (baseFontSize * 1.15);
  const drawChiselLine = (yOff: number) => {
    ctx.strokeStyle = 'rgba(18, 16, 14, 0.65)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(-ruleW * 0.5, yOff);
    ctx.lineTo(ruleW * 0.5, yOff);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(218, 206, 184, 0.25)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-ruleW * 0.5, yOff + 1.3);
    ctx.lineTo(ruleW * 0.5, yOff + 1.3);
    ctx.stroke();
  };

  drawChiselLine(-totalH * 0.64);

  lines.forEach((line, idx) => {
    const ly = (idx - (lines.length - 1) * 0.5) * (baseFontSize * 1.14);
    // Light bottom-right bevel (chiseled limestone catch-light)
    ctx.fillStyle = 'rgba(222, 212, 190, 0.34)';
    ctx.fillText(line, 1.1, ly + 1.2, maxWidth);
    // Deep carved dark-stone groove
    ctx.fillStyle = 'rgba(22, 19, 16, 0.88)';
    ctx.fillText(line, 0, ly, maxWidth);
  });

  drawChiselLine(totalH * 0.66);

  // Subtle carved floor/room epitaph below the rule
  const subFont = Math.max(9, Math.round(baseFontSize * 0.58));
  ctx.font = `600 ${subFont}px "Barlow", Georgia, serif`;
  const epitaph = `FLOOR ${floorNum} · ROOM ${roomIndex}`;
  const subY = totalH * 0.66 + subFont * 1.35;
  ctx.fillStyle = 'rgba(215, 204, 182, 0.26)';
  ctx.fillText(epitaph, 0.8, subY + 0.9, maxWidth);
  ctx.fillStyle = 'rgba(26, 22, 18, 0.78)';
  ctx.fillText(epitaph, 0, subY, maxWidth);

  ctx.restore();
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
    this.scratchCanvas.width = 420;
    this.scratchCanvas.height = 460;
    this.scratchCtx = this.scratchCanvas.getContext('2d');

    this.outlineCanvas = document.createElement('canvas');
    this.outlineCanvas.width = 420;
    this.outlineCanvas.height = 460;
    this.outlineCtx = this.outlineCanvas.getContext('2d');

    // Accessible interactive hit targets positioned over each live animated character
    const hitLayer = document.createElement('div');
    hitLayer.className = 'floor-mode-hit-layer';

    const cands = fp.floorModeCandidates;
    const count = cands.length;
    for (let i = 0; i < count; i += 1) {
      const cand = cands[i];
      // Spread approaching strangers naturally in the clearing to the right of Pip
      const spanMin = count >= 4 ? 0.43 : 0.45;
      const spanMax = count >= 4 ? 0.72 : 0.70;
      const frac = count === 1 ? 0.5 : i / (count - 1);
      const normX = spanMin + frac * (spanMax - spanMin);
      const normY = 0.79 + (i % 2 === 0 ? 0.015 : -0.02);

      let rigPlayer: RigPlayer | null = null;
      let rigBundle: RigBundle | null = null;
      if (!hasSpriteSheetClip(cand.classId as 'warrior' | 'sorceress', 'idle')) {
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
        normX,
        normY,
        phaseOffset: i * 0.43,
        rigPlayer,
        rigBundle,
        hitButton: btn,
        screenBox: { x: 0, y: 0, w: 120, h: 240 },
      });
    }

    // Diegetic hover tooltip modal (weathered parchment & bronze plaque)
    this.tooltipEl = document.createElement('div');
    this.tooltipEl.className = 'floor-mode-tooltip';
    this.tooltipEl.hidden = true;
    this.tooltipEl.setAttribute('role', 'tooltip');

    // Right-hand Absorbed Traits reliquary panel
    const traitsPanel = this.buildAbsorbedTraitsPanel();

    // Subtle diegetic bottom prompt whisper (zero emojis, no "Floor Mode - No Host" header)
    const whisper = document.createElement('div');
    whisper.className = 'floor-mode-whisper';
    whisper.textContent = 'Strangers gather by the fresh grave. Approach a vessel to claim your next host.';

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
      // Show most recently absorbed at top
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
    const tipW = 264;
    const tipH = 205;
    const centerX = slot.screenBox.x + slot.screenBox.w * 0.5;
    let left = centerX - tipW * 0.5;
    let top = slot.screenBox.y - tipH - 14;
    if (top < 16) {
      top = Math.min(rect.height - tipH - 16, slot.screenBox.y + 18);
    }
    // Keep clear of the right-hand Absorbed Traits panel (~310px)
    const maxLeft = Math.max(16, rect.width - 325 - tipW);
    left = Math.max(16, Math.min(maxLeft, left));
    this.tooltipEl.style.left = `${Math.round(left)}px`;
    this.tooltipEl.style.top = `${Math.round(top)}px`;
  }

  private tick = (now: number): void => {
    if (this.disposed) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTs) / 1000));
    this.lastTs = now;
    this.elapsed += dt;

    for (const slot of this.slots) {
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

    // 1. Atmospheric moonlit clearing vignette over the dark forest room
    const bgGrad = ctx.createRadialGradient(
      cssW * 0.42, cssH * 0.56, cssH * 0.08,
      cssW * 0.45, cssH * 0.55, cssW * 0.72,
    );
    bgGrad.addColorStop(0, 'rgba(10, 14, 18, 0.36)');
    bgGrad.addColorStop(0.55, 'rgba(7, 9, 13, 0.68)');
    bgGrad.addColorStop(1, 'rgba(4, 5, 8, 0.88)');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, cssW, cssH);

    // Muddy ground plane shadow band
    const groundY = cssH * 0.80;
    const earthGrad = ctx.createLinearGradient(0, groundY - 46, 0, cssH);
    earthGrad.addColorStop(0, 'rgba(8, 10, 11, 0)');
    earthGrad.addColorStop(0.38, 'rgba(10, 12, 11, 0.72)');
    earthGrad.addColorStop(1, 'rgba(6, 7, 8, 0.96)');
    ctx.fillStyle = earthGrad;
    ctx.fillRect(0, groundY - 46, cssW, cssH - groundY + 46);

    // 2. Crude weathered grave marker on the left with the fallen host's name carved into the stone
    const graveH = Math.max(170, Math.min(280, cssH * 0.36));
    const graveX = cssW * 0.165;
    const graveBaseY = groundY + 12;

    // Grounded contact shadow beneath grave & sword
    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
    ctx.beginPath();
    ctx.ellipse(graveX + 36, graveBaseY + 2, graveH * 0.68, graveH * 0.11, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    if (this.graveImg.complete && this.graveImg.naturalWidth > 0) {
      const aspect = this.graveImg.naturalWidth / this.graveImg.naturalHeight;
      const graveW = graveH * aspect;
      const gx = graveX - graveW * 0.5;
      const gy = graveBaseY - graveH;
      ctx.drawImage(this.graveImg, gx, gy, graveW, graveH);

      drawCarvedGraveInscription(
        ctx,
        this.fp.lastFallenHostName ?? 'FALLEN VESSEL',
        this.fp.currentRoomIndex,
        this.fp.floor,
        graveX,
        gy + graveH * 0.44,
        graveW * 0.56,
      );
    }

    // 3. Pip the Sword planted right beside the grave marker with dynamic carved Death Notches!
    const swordX = graveX + graveH * 0.50;
    const swordBaseY = graveBaseY + 8;
    const swordH = graveH * 1.08;

    // Subtle emerald/violet arcane aura pulsing from Pip on the muddy earth
    const pulse = 0.5 + 0.5 * Math.sin(this.elapsed * 2.6);
    const aura = ctx.createRadialGradient(
      swordX, swordBaseY - swordH * 0.45, 6,
      swordX, swordBaseY - swordH * 0.45, swordH * 0.52,
    );
    aura.addColorStop(0, `rgba(92, 232, 152, ${0.18 + pulse * 0.10})`);
    aura.addColorStop(0.5, `rgba(155, 92, 245, ${0.09 + pulse * 0.05})`);
    aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(swordX, swordBaseY - swordH * 0.45, swordH * 0.52, 0, Math.PI * 2);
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
      ctx.rotate(0.14); // planted slightly angled into the muddy earth beside the grave
      ctx.drawImage(this.notchedSword, -swordW * 0.5, -swordH * 0.92, swordW, swordH);
      ctx.restore();

      // Small mound of disturbed mud overlapping the embedded blade tip
      ctx.save();
      ctx.fillStyle = 'rgba(20, 17, 14, 0.92)';
      ctx.beginPath();
      ctx.ellipse(swordX - 2, swordBaseY + 2, 22, 7, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 4. Fully animated idle candidate characters standing in the clearing
    const targetIdleH = Math.max(195, Math.min(310, cssH * 0.41));
    for (let i = 0; i < this.slots.length; i += 1) {
      const slot = this.slots[i];
      const isHovered = this.hoveredIndex === i;
      const cx = cssW * slot.normX;
      const cy = cssH * slot.normY;
      const charH = targetIdleH * (isHovered ? 1.04 : 1.0);

      // Ground contact shadow + hover selection ring
      ctx.save();
      if (isHovered) {
        const ringGrad = ctx.createRadialGradient(cx, cy + 4, 8, cx, cy + 4, charH * 0.34);
        ringGrad.addColorStop(0, 'rgba(240, 198, 108, 0.42)');
        ringGrad.addColorStop(0.65, 'rgba(104, 232, 160, 0.22)');
        ringGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = ringGrad;
        ctx.beginPath();
        ctx.ellipse(cx, cy + 4, charH * 0.34, charH * 0.08, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(0, 0, 0, 0.56)';
      ctx.beginPath();
      ctx.ellipse(cx, cy + 4, charH * 0.24, charH * 0.055, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Render animated character onto scratch canvas so we can draw a crisp silhouette outline on hover
      this.drawAnimatedCandidate(ctx, slot, cx, cy, charH, isHovered);

      // Sync accessible hit button bounds to the character's standing silhouette
      const boxW = Math.round(charH * 0.56);
      const boxH = Math.round(charH * 1.05);
      const boxX = Math.round(cx - boxW * 0.5);
      const boxY = Math.round(cy - boxH + 10);
      slot.screenBox = { x: boxX, y: boxY, w: boxW, h: boxH };
      slot.hitButton.style.left = `${boxX}px`;
      slot.hitButton.style.top = `${boxY}px`;
      slot.hitButton.style.width = `${boxW}px`;
      slot.hitButton.style.height = `${boxH}px`;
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
    isHovered: boolean,
  ): void {
    const sCtx = this.scratchCtx;
    const oCtx = this.outlineCtx;
    if (!sCtx || !oCtx) return;

    const sw = this.scratchCanvas.width;
    const sh = this.scratchCanvas.height;
    const anchorX = sw * 0.5;
    const anchorY = sh - 24;

    sCtx.clearRect(0, 0, sw, sh);

    const cls = slot.cand.classId;
    let drawn = false;
    if (cls === 'warrior' || cls === 'sorceress') {
      drawn = drawSpriteSheetCharacterTo2D(
        sCtx,
        cls,
        'idle',
        this.elapsed + slot.phaseOffset,
        anchorX,
        anchorY,
        charH,
        true, // face left toward Pip & the grave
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
        const rigScale = charH / 2.25;
        slot.rigBundle.renderer.drawAt(sCtx, slot.rigPlayer.pose, anchorX, anchorY, rigScale, true, 1);
      }
    }

    const destX = cx - anchorX;
    const destY = cy - anchorY;

    // On hover, composite a crisp glowing forged-gold silhouette outline around the exact character alpha!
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
      ctx.globalAlpha = 0.78;
    }
    ctx.drawImage(this.scratchCanvas, destX, destY);
    ctx.restore();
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
