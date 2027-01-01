/**
 * Live Crypt Room & 2D Skeletal Rig Stage for PIP — the Sword.
 *
 * Renders the wide-open painted stone crypt backdrop, grounded contact shadows,
 * real animated skeletal characters (Host + Pip on left, Grave Goblin on right)
 * using the repo's compiled rigs, clips, and packed SpriteAtlases, plus an open
 * floor dice-pile arena layer with room for millions of dice particles & dunes.
 */
import type { SpriteAtlas, SpriteAtlasFrame } from '../assets/schemas.ts';
import { ClipSchema } from '../anim/clipSchema.ts';
import { RigPlayer } from '../anim/player.ts';
import { createCharacterPlayer, EquipmentRigPlayer } from '../anim/equipment.ts';
import {
  drawHybridCharacterTo2D,
  evaluateHybridPose,
  preloadHybridCharacterPoses,
  type HybridClipId,
} from '../anim/hybridPosePlayer.ts';
import { RigSchema } from '../anim/rigSchema.ts';
import {
  FLOATS_PER_SOCKET,
  FLOATS_PER_WORLD_BONE,
  compileClip,
  compileRig,
  type CompiledClip,
  type CompiledRig,
  type RigPoseState,
} from '../anim/solver.ts';
import type { AllHostClassId } from '../game/core/index.ts';

// Static JSON imports for rigs & clips (zero runtime fetch race in dev & release ZIP).
import warriorRigJson from '../../content/rigs/warrior.rig.json';
import thiefRigJson from '../../content/rigs/thief.rig.json';
import rangerRigJson from '../../content/rigs/ranger.rig.json';
import sorceressRigJson from '../../content/rigs/sorceress.rig.json';
import goblinRigJson from '../../content/rigs/goblin.rig.json';

import warriorIdle from '../../content/anims/warrior/idle.anim.json';
import warriorAttack from '../../content/anims/warrior/attack.anim.json';
import warriorHurt from '../../content/anims/warrior/hurt.anim.json';
import warriorDie from '../../content/anims/warrior/die.anim.json';
import warriorPickup from '../../content/anims/warrior/pickup.anim.json';

import thiefIdle from '../../content/anims/thief/idle.anim.json';
import thiefAttack from '../../content/anims/thief/attack.anim.json';
import thiefHurt from '../../content/anims/thief/hurt.anim.json';
import thiefDie from '../../content/anims/thief/die.anim.json';
import thiefPickup from '../../content/anims/thief/pickup.anim.json';

import rangerIdle from '../../content/anims/ranger/idle.anim.json';
import rangerAttack from '../../content/anims/ranger/attack.anim.json';
import rangerHurt from '../../content/anims/ranger/hurt.anim.json';
import rangerDie from '../../content/anims/ranger/die.anim.json';
import rangerPickup from '../../content/anims/ranger/pickup.anim.json';

import sorceressIdle from '../../content/anims/sorceress/idle.anim.json';
import sorceressAttack from '../../content/anims/sorceress/attack.anim.json';
import sorceressHurt from '../../content/anims/sorceress/hurt.anim.json';
import sorceressDie from '../../content/anims/sorceress/die.anim.json';
import sorceressPickup from '../../content/anims/sorceress/pickup.anim.json';

import goblinIdle from '../../content/anims/goblin/idle.anim.json';
import goblinAttack from '../../content/anims/goblin/attack.anim.json';
import goblinHurt from '../../content/anims/goblin/hurt.anim.json';
import goblinDie from '../../content/anims/goblin/die.anim.json';

import warriorAtlasJson from '../../public/assets/art/warrior/warrior_atlas.json';
import thiefAtlasJson from '../../public/assets/art/thief/thief_atlas.json';
import rangerAtlasJson from '../../public/assets/art/ranger/ranger_atlas.json';
import sorceressAtlasJson from '../../public/assets/art/sorceress/sorceress_atlas.json';
import goblinAtlasJson from '../../public/assets/art/goblin/goblin_atlas.json';

export type StageCharacterId = AllHostClassId | 'goblin';

interface ResolvedFrame {
  x: number;
  y: number;
  w: number;
  h: number;
  defaultPivotX: number;
  defaultPivotY: number;
}

interface CharacterBundle {
  rig: CompiledRig;
  clips: CompiledClip[];
  atlas: SpriteAtlas;
  frames: Map<string, ResolvedFrame>;
  imageUrl: string;
}

interface ActiveActor {
  id: StageCharacterId;
  player: RigPlayer;
  bundle: CharacterBundle;
  queue: string[];
  oneShotTimeLeft: number;
  isDead: boolean;
}

interface FloorDieParticle {
  x: number; // normalized 0..1 of stage width
  y: number; // normalized 0..1 of stage height
  vx: number;
  vy: number;
  rot: number;
  vrot: number;
  face: number; // 1..6
  size: number;
  settled: boolean;
  tint: 'bone' | 'ember' | 'steel';
}

interface FloatingCallout {
  text: string;
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  age: number;
  duration: number;
  color: string;
}

function assetUrl(relPath: string): string {
  const base = import.meta.env.BASE_URL || './';
  const prefix = base.endsWith('/') ? base : `${base}/`;
  return `${prefix}${relPath}`;
}

function buildFrameMap(atlas: SpriteAtlas): Map<string, ResolvedFrame> {
  const map = new Map<string, ResolvedFrame>();
  for (const [name, f] of Object.entries<SpriteAtlasFrame>(atlas.frames)) {
    const resolved: ResolvedFrame = {
      x: f.x,
      y: f.y,
      w: f.w,
      h: f.h,
      defaultPivotX: f.pivotX * f.w,
      defaultPivotY: f.pivotY * f.h,
    };
    if (f.part) map.set(f.part, resolved);
    if (!map.has(name)) map.set(name, resolved);
  }
  return map;
}

const RAW_CHARACTERS: Readonly<Record<StageCharacterId, {
  rig: unknown;
  clips: readonly unknown[];
  atlas: unknown;
  imageRel: string;
}>> = {
  warrior: {
    rig: warriorRigJson,
    clips: [warriorIdle, warriorAttack, warriorHurt, warriorDie, warriorPickup],
    atlas: warriorAtlasJson,
    imageRel: 'assets/art/warrior/warrior_atlas.png',
  },
  thief: {
    rig: thiefRigJson,
    clips: [thiefIdle, thiefAttack, thiefHurt, thiefDie, thiefPickup],
    atlas: thiefAtlasJson,
    imageRel: 'assets/art/thief/thief_atlas.png',
  },
  ranger: {
    rig: rangerRigJson,
    clips: [rangerIdle, rangerAttack, rangerHurt, rangerDie, rangerPickup],
    atlas: rangerAtlasJson,
    imageRel: 'assets/art/ranger/ranger_atlas.png',
  },
  sorceress: {
    rig: sorceressRigJson,
    clips: [sorceressIdle, sorceressAttack, sorceressHurt, sorceressDie, sorceressPickup],
    atlas: sorceressAtlasJson,
    imageRel: 'assets/art/sorceress/sorceress_atlas.png',
  },
  goblin: {
    rig: goblinRigJson,
    clips: [goblinIdle, goblinAttack, goblinHurt, goblinDie],
    atlas: goblinAtlasJson,
    imageRel: 'assets/art/goblin/goblin_atlas.png',
  },
};

const COMPILED_CACHE = new Map<StageCharacterId, CharacterBundle>();
const IMAGE_CACHE = new Map<string, HTMLImageElement>();

function getBundle(id: StageCharacterId): CharacterBundle {
  const existing = COMPILED_CACHE.get(id);
  if (existing) return existing;
  const raw = RAW_CHARACTERS[id];
  const rigDef = RigSchema.parse(raw.rig);
  const rig = compileRig(rigDef);
  const clips = raw.clips.map((c) => compileClip(ClipSchema.parse(c), rigDef, rig));
  const atlas = raw.atlas as SpriteAtlas;
  const bundle: CharacterBundle = {
    rig,
    clips,
    atlas,
    frames: buildFrameMap(atlas),
    imageUrl: assetUrl(raw.imageRel),
  };
  COMPILED_CACHE.set(id, bundle);
  return bundle;
}

function getCachedImage(url: string): HTMLImageElement {
  const cached = IMAGE_CACHE.get(url);
  if (cached) return cached;
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  IMAGE_CACHE.set(url, img);
  return img;
}

function drawRigTo2D(
  ctx: CanvasRenderingContext2D,
  rig: CompiledRig,
  pose: RigPoseState,
  frames: Map<string, ResolvedFrame>,
  atlasImg: HTMLImageElement,
  rootScreenX: number,
  rootScreenY: number,
  scalePx: number,
  flipX: boolean,
): void {
  if (!atlasImg.complete || atlasImg.naturalWidth === 0) return;

  const signX = flipX ? -1 : 1;
  const W = pose.worldTransforms;
  const SW = pose.socketWorld;

  ctx.save();
  for (let orderPos = 0; orderPos < rig.slotCount; orderPos += 1) {
    const slotIdx = pose.drawOrder[orderPos];
    const attIdx = pose.slotAttachments[slotIdx];
    if (attIdx < 0) continue;

    const att = rig.attachments[attIdx];
    const frame = frames.get(att.part);
    if (!frame) continue;

    let worldOverrideSocket = -1;
    for (let s = 0; s < rig.socketCount; s += 1) {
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
      ma = cosR * att.scaleX * scalePx * signX;
      mb = sinR * att.scaleX * scalePx;
      mc = -sinR * att.scaleY * scalePx * signX;
      md = cosR * att.scaleY * scalePx;
      tx = sx * scalePx * signX;
      ty = sy * scalePx;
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

      const ca = ba * la + bc * lb;
      const cb = bb * la + bd * lb;
      const cc = ba * lc + bc * ld;
      const cd = bb * lc + bd * ld;
      const c_tx = ba * att.x + bc * att.y + btx;
      const c_ty = bb * att.x + bd * att.y + bty;

      ma = ca * scalePx * signX;
      mb = cb * scalePx;
      mc = cc * scalePx * signX;
      md = cd * scalePx;
      tx = c_tx * scalePx * signX;
      ty = c_ty * scalePx;
    }

    const pivotX = att.pivotX !== undefined ? att.pivotX : frame.defaultPivotX;
    const pivotY = att.pivotY !== undefined ? att.pivotY : frame.defaultPivotY;

    ctx.setTransform(ma, -mb, -mc, md, rootScreenX + tx, rootScreenY - ty);
    ctx.drawImage(
      atlasImg,
      frame.x,
      frame.y,
      frame.w,
      frame.h,
      -pivotX,
      -pivotY,
      frame.w,
      frame.h,
    );
  }
  ctx.restore();
}

export class CombatStage {
  readonly root: HTMLDivElement;
  readonly diceArena: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly bgImg: HTMLImageElement;
  private readonly dieImgs: HTMLImageElement[];

  private hostActor: ActiveActor | null = null;
  private enemyActor: ActiveActor | null = null;
  private floorDice: FloorDieParticle[] = [];
  private callouts: FloatingCallout[] = [];
  private active = false;
  private reducedMotion = false;
  private suppressHostDraw = false;
  private disposed = false;
  private raf = 0;
  private lastTs = 0;
  private clock = 0;
  private seedCursor = 1;

  constructor() {
    this.root = document.createElement('div');
    this.root.className = 'crypt-room-stage';
    this.root.dataset.testid = 'crypt-room-stage';

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'crypt-room-canvas';
    this.canvas.width = 1280;
    this.canvas.height = 720;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Failed to initialize 2D context for CombatStage.');
    this.ctx = ctx;

    // Transparent floor arena overlay reserved for 3D hero dice & fluid sand simulation.
    this.diceArena = document.createElement('div');
    this.diceArena.className = 'dice-floor-arena';
    this.diceArena.dataset.testid = 'dice-floor-arena';

    this.root.append(this.canvas, this.diceArena);

    this.bgImg = getCachedImage(assetUrl('assets/ui/crypt_bg.png'));
    this.dieImgs = [1, 2, 3, 4, 5, 6].map((n) => getCachedImage(assetUrl(`assets/ui/bone_die_${n}.png`)));
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
  }

  /** Suppresses built-in host canvas draw when an external live CutoutStage renders the host in-room. */
  setSuppressHostDraw(suppress: boolean): void {
    this.suppressHostDraw = suppress;
  }

  setActive(active: boolean): void {
    if (this.disposed) return;
    if (this.active === active) return;
    this.active = active;
    if (active) {
      this.lastTs = performance.now();
      this.loop(this.lastTs);
    } else if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }

  /** Sets the active host & enemy rigs on the crypt floor. */
  setCombatants(hostClass: AllHostClassId, options?: { enemyId?: string; resetFloorDice?: boolean; playPickup?: boolean }): void {
    if (!this.hostActor || this.hostActor.id !== hostClass) {
      if (hostClass === 'sorceress' || hostClass === 'warrior') {
        preloadHybridCharacterPoses(hostClass);
      }
      this.hostActor = this.createActor(hostClass);
      if (options?.playPickup && this.hostActor.player.getClip('pickup')) {
        this.queueClips(this.hostActor, ['pickup']);
      }
    }
    if (!this.enemyActor) {
      this.enemyActor = this.createActor('goblin');
    }
    if (options?.resetFloorDice) {
      this.floorDice = [];
      this.callouts = [];
      this.hostActor.isDead = false;
      this.enemyActor.isDead = false;
      this.hostActor.player.play('idle', 0);
      this.enemyActor.player.play('idle', 0);
    }
    if (this.active) this.drawFrame();
  }

  /** Plays combat beat animations and scatters rolled bone dice onto the crypt floor! */
  playTurnBeat(beat: {
    hostAttacked: boolean;
    hostHurt: boolean;
    hostDied: boolean;
    enemyAttacked: boolean;
    enemyHurt: boolean;
    enemyDied: boolean;
    attackDamageLabel?: string;
    parryLabel?: string;
    rolledFaces?: readonly number[];
    bladeHeat?: number;
  }): void {
    if (this.hostActor) {
      const seq: string[] = [];
      if (beat.hostAttacked) seq.push('attack');
      if (beat.hostDied) {
        seq.push('die');
        this.hostActor.isDead = true;
      } else if (beat.hostHurt) {
        seq.push('hurt');
      }
      if (seq.length > 0) this.queueClips(this.hostActor, seq);
    }

    if (this.enemyActor) {
      const seq: string[] = [];
      if (beat.enemyDied) {
        seq.push('die');
        this.enemyActor.isDead = true;
      } else {
        if (beat.enemyHurt) seq.push('hurt');
        if (beat.enemyAttacked) seq.push('attack');
      }
      if (seq.length > 0) this.queueClips(this.enemyActor, seq);
    }

    if (beat.attackDamageLabel) {
      this.callouts.push({
        text: beat.attackDamageLabel,
        x: 0.72,
        y: 0.49,
        age: 0,
        duration: 1.25,
        color: (beat.bladeHeat ?? 0) > 0 ? '#ffab4c' : '#ff7b72',
      });
    }
    if (beat.parryLabel) {
      this.callouts.push({
        text: beat.parryLabel,
        x: 0.3,
        y: 0.43,
        age: 0,
        duration: 1.25,
        color: '#86ccff',
      });
    }

    if (beat.rolledFaces && beat.rolledFaces.length > 0) {
      this.scatterFloorDice(beat.rolledFaces, (beat.bladeHeat ?? 0) > 0 ? 'ember' : 'bone');
    }
  }

  /** Scatters fresh bone dice particles onto the wide open stone crypt floor. */
  scatterFloorDice(faces: readonly number[], tint: 'bone' | 'ember' | 'steel' = 'bone'): void {
    const MAX_FLOOR_DICE = 240;
    for (const rawFace of faces) {
      this.seedCursor = (Math.imul(this.seedCursor, 1664525) + 1013904223) >>> 0;
      const r1 = (this.seedCursor & 0xffff) / 0xffff;
      this.seedCursor = (Math.imul(this.seedCursor, 1664525) + 1013904223) >>> 0;
      const r2 = (this.seedCursor & 0xffff) / 0xffff;
      const face = Math.max(1, Math.min(6, ((Math.trunc(rawFace) - 1) % 6 + 6) % 6 + 1));

      this.floorDice.push({
        x: 0.37 + r1 * 0.26,
        y: this.reducedMotion ? 0.635 + r2 * 0.065 : 0.50 + r2 * 0.05,
        vx: (r1 - 0.5) * 0.16,
        vy: this.reducedMotion ? 0 : -0.10 - r2 * 0.08,
        rot: (r1 - 0.5) * 1.4,
        vrot: this.reducedMotion ? 0 : (r2 - 0.5) * 6,
        face,
        size: 19 + Math.round(r2 * 6),
        settled: this.reducedMotion,
        tint,
      });
    }
    if (this.floorDice.length > MAX_FLOOR_DICE) {
      this.floorDice.splice(0, this.floorDice.length - MAX_FLOOR_DICE);
    }
  }

  private createActor(id: StageCharacterId): ActiveActor {
    const bundle = getBundle(id);
    getCachedImage(bundle.imageUrl);
    const player = createCharacterPlayer(bundle.rig, bundle.clips);
    player.play('idle', 0);
    return {
      id,
      player,
      bundle,
      queue: [],
      oneShotTimeLeft: 0,
      isDead: false,
    };
  }

  private queueClips(actor: ActiveActor, clips: string[]): void {
    const valid = clips.filter((c) => actor.player.getClip(c) !== undefined);
    if (valid.length === 0) return;
    actor.queue = valid.slice();
    this.startNextClip(actor);
  }

  private startNextClip(actor: ActiveActor): void {
    const next = actor.queue.shift();
    if (!next) {
      if (!actor.isDead) {
        actor.player.play('idle', 0.15);
      }
      actor.oneShotTimeLeft = 0;
      return;
    }
    const clip = actor.player.getClip(next);
    if (!clip) return;
    const isDie = next === 'die';
    actor.player.play(next, 0.1);
    actor.oneShotTimeLeft = isDie ? 0 : Math.max(0.25, clip.duration);
  }

  private stepActor(actor: ActiveActor, dt: number): void {
    const stepDt = this.reducedMotion ? 0 : dt;
    actor.player.update(stepDt);
    if (actor.oneShotTimeLeft > 0) {
      actor.oneShotTimeLeft -= dt;
      if (actor.oneShotTimeLeft <= 0) {
        this.startNextClip(actor);
      }
    }
  }

  private loop = (now: number): void => {
    if (!this.active || this.disposed) return;
    const dt = Math.min(0.05, Math.max(0, (now - this.lastTs) / 1000));
    this.lastTs = now;
    this.clock += dt;

    if (this.hostActor) this.stepActor(this.hostActor, dt);
    if (this.enemyActor) this.stepActor(this.enemyActor, dt);

    // Step tumbling bone dice particles resting into piles on the crypt flagstones.
    for (const d of this.floorDice) {
      if (d.settled) continue;
      d.vy += 3.6 * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.rot += d.vrot * dt;
      const floorY = 0.625 + ((d.face * 17 + d.size * 13) % 9) * 0.008;
      if (d.y >= floorY) {
        d.y = floorY;
        if (Math.abs(d.vy) < 0.12) {
          d.settled = true;
          d.vx = 0;
          d.vy = 0;
          d.vrot = 0;
        } else {
          d.vy = -d.vy * 0.3;
          d.vx *= 0.55;
          d.vrot *= 0.45;
        }
      }
    }

    for (let i = this.callouts.length - 1; i >= 0; i -= 1) {
      this.callouts[i].age += dt;
      if (this.callouts[i].age >= this.callouts[i].duration) {
        this.callouts.splice(i, 1);
      }
    }

    this.drawFrame();
    this.raf = requestAnimationFrame(this.loop);
  };

  private drawFrame(): void {
    const rect = this.root.getBoundingClientRect();
    const cssW = Math.max(640, Math.round(rect.width || 1280));
    const cssH = Math.max(360, Math.round(rect.height || 720));
    if (this.canvas.width !== cssW || this.canvas.height !== cssH) {
      this.canvas.width = cssW;
      this.canvas.height = cssH;
    }

    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    // 1. Crypt room background (cover fit)
    if (this.bgImg.complete && this.bgImg.naturalWidth > 0) {
      const imgAspect = this.bgImg.naturalWidth / this.bgImg.naturalHeight;
      const viewAspect = cssW / cssH;
      let drawW = cssW;
      let drawH = cssH;
      let ox = 0;
      let oy = 0;
      if (viewAspect > imgAspect) {
        drawH = cssW / imgAspect;
        oy = (cssH - drawH) * 0.45;
      } else {
        drawW = cssH * imgAspect;
        ox = (cssW - drawW) * 0.5;
      }
      ctx.drawImage(this.bgImg, ox, oy, drawW, drawH);
    } else {
      const grad = ctx.createRadialGradient(cssW * 0.5, cssH * 0.35, cssW * 0.08, cssW * 0.5, cssH * 0.5, cssW * 0.7);
      grad.addColorStop(0, '#23202a');
      grad.addColorStop(1, '#0c0b10');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, cssW, cssH);
    }

    // Subtle emerald brazier glow flicker along the left & right crypt pillars.
    const flicker = this.reducedMotion ? 0.14 : 0.11 + 0.04 * Math.sin(this.clock * 4.3);
    for (const bx of [0.1, 0.9]) {
      const glow = ctx.createRadialGradient(cssW * bx, cssH * 0.35, 6, cssW * bx, cssH * 0.38, cssW * 0.18);
      glow.addColorStop(0, `rgba(74, 245, 138, ${flicker.toFixed(3)})`);
      glow.addColorStop(1, 'rgba(74, 245, 138, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, cssW, cssH);
    }

    // Ground plane reference: keeps both characters fully visible head-to-boot above the bottom dock
    // with wide-open stone flagstones between them for piles of millions of dice.
    const groundY = cssH * 0.635;
    const hostX = cssW * 0.27;
    const enemyX = cssW * 0.725;

    // 2. Grounded contact shadows beneath both characters.
    ctx.save();
    for (const [cx, rx, ry] of [
      [hostX, cssW * 0.068, cssH * 0.022],
      [enemyX, cssW * 0.056, cssH * 0.019],
    ] as const) {
      const shadow = ctx.createRadialGradient(cx, groundY + 4, 2, cx, groundY + 4, rx);
      shadow.addColorStop(0, 'rgba(0, 0, 0, 0.66)');
      shadow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = shadow;
      ctx.beginPath();
      ctx.ellipse(cx, groundY + 4, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // 3. Persistent bone dice resting on the rear/mid stone floor (behind foreground actions).
    for (const d of this.floorDice) {
      const img = this.dieImgs[d.face - 1];
      if (!img || !img.complete || img.naturalWidth === 0) continue;
      const px = d.x * cssW;
      const py = d.y * cssH;
      const sz = d.size * (cssH / 720);
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(d.rot);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
      ctx.beginPath();
      ctx.ellipse(0, sz * 0.36, sz * 0.44, sz * 0.16, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.drawImage(img, -sz * 0.5, -sz * 0.5, sz, sz);
      ctx.restore();
    }

    // 4. Skeletal character rigs standing grounded on the crypt flagstones!
    const hostScale = (cssH / 720) * 0.44;
    const goblinScale = (cssH / 720) * 0.50;

    if (this.hostActor && !this.suppressHostDraw) {
      let drewHybrid = false;
      if (this.hostActor.id === 'sorceress' || this.hostActor.id === 'warrior') {
        const clipId = (this.hostActor.player.currentClipId ?? 'idle') as HybridClipId;
        const eqMode = this.hostActor.player instanceof EquipmentRigPlayer
          ? this.hostActor.player.selectedEquipment
          : 'one-hand';
        const sample = evaluateHybridPose(clipId, this.hostActor.player.time, eqMode, this.reducedMotion);
        const heightScale = this.hostActor.id === 'warrior' ? 0.43 : 0.40;
        drewHybrid = drawHybridCharacterTo2D(ctx, this.hostActor.id, sample, hostX, groundY + 4, cssH * heightScale, false);
      }
      if (!drewHybrid) {
        const img = getCachedImage(this.hostActor.bundle.imageUrl);
        drawRigTo2D(
          ctx,
          this.hostActor.bundle.rig,
          this.hostActor.player.pose,
          this.hostActor.bundle.frames,
          img,
          hostX,
          groundY,
          hostScale,
          false,
        );
      }
    }

    if (this.enemyActor) {
      const img = getCachedImage(this.enemyActor.bundle.imageUrl);
      drawRigTo2D(
        ctx,
        this.enemyActor.bundle.rig,
        this.enemyActor.player.pose,
        this.enemyActor.bundle.frames,
        img,
        enemyX,
        groundY,
        goblinScale,
        true,
      );
    }

    // 5. Crisp floating combat callouts in Bebas Neue.
    if (this.callouts.length > 0) {
      ctx.save();
      ctx.textAlign = 'center';
      ctx.font = `700 ${Math.round(cssH * 0.045)}px "Bebas Neue", Impact, sans-serif`;
      for (const c of this.callouts) {
        const t = Math.min(1, c.age / c.duration);
        const alpha = t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3;
        const rise = this.reducedMotion ? 0 : t * cssH * 0.07;
        const x = c.x * cssW;
        const y = c.y * cssH - rise;
        ctx.globalAlpha = Math.max(0, alpha);
        ctx.lineWidth = 4;
        ctx.strokeStyle = 'rgba(10, 8, 12, 0.9)';
        ctx.strokeText(c.text, x, y);
        ctx.fillStyle = c.color;
        ctx.fillText(c.text, x, y);
      }
      ctx.restore();
    }

    // Soft bottom floor vignette so the bottom actions dock blends diegetically into the stone.
    const bottomGrad = ctx.createLinearGradient(0, cssH * 0.74, 0, cssH);
    bottomGrad.addColorStop(0, 'rgba(8, 7, 11, 0)');
    bottomGrad.addColorStop(1, 'rgba(8, 7, 11, 0.86)');
    ctx.fillStyle = bottomGrad;
    ctx.fillRect(0, cssH * 0.74, cssW, cssH * 0.26);
  }

  dispose(): void {
    this.disposed = true;
    this.setActive(false);
    this.root.remove();
  }
}
