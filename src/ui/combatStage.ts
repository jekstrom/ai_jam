/**
 * Live Crypt Room & 2D Skeletal Rig Stage for PIP — the Sword.
 *
 * Renders the wide-open painted stone crypt backdrop, grounded contact shadows,
 * real animated skeletal characters (Host + Pip on left, Grave Goblin on right)
 * using the repo's compiled rigs, clips, and packed SpriteAtlases, plus an open
 * floor dice-pile arena layer with room for millions of dice particles & dunes.
 */
import type { SpriteAtlas } from '../assets/schemas.ts';
import { ClipSchema } from '../anim/clipSchema.ts';
import { RigPlayer } from '../anim/player.ts';
import { createCharacterPlayer, EquipmentRigPlayer } from '../anim/equipment.ts';
import {
  drawHybridCharacterTo2D,
  evaluateHybridPose,
  preloadHybridCharacterPoses,
  type HybridClipId,
} from '../anim/hybridPosePlayer.ts';
import {
  drawSpriteSheetCharacterTo2D,
  getSpriteSheetClipDuration,
  hasSpriteSheetClip,
  preloadSpriteSheetCharacter,
  type SpriteSheetClipId,
} from '../anim/spriteSheetPlayer.ts';
import { CanvasRigRenderer } from '../anim/canvasRigRenderer.ts';
import { RigSchema } from '../anim/rigSchema.ts';
import {
  compileClip,
  compileRig,
  type CompiledClip,
  type CompiledRig,
} from '../anim/solver.ts';
import type { AllHostClassId, CastDieTrigger } from '../game/core/index.ts';
import { ForestRoomRenderer } from './forestRoomRenderer.ts';
import { CombatDuneEngine, type CombatDieTint, type HeroDieThrowSpec } from '../dice/combatDuneEngine.ts';
import { CombatSplashPanel } from './combatSplashPanel.ts';

// Static JSON imports for rigs & clips (zero runtime fetch race in dev & release ZIP).
import warriorRigJson from '../../content/rigs/warrior_spine.rig.json';
import thiefRigJson from '../../content/rigs/thief.rig.json';
import rangerRigJson from '../../content/rigs/ranger.rig.json';
import sorceressRigJson from '../../content/rigs/sorceress.rig.json';
import goblinRigJson from '../../content/rigs/goblin.rig.json';

import warriorIdle from '../../content/anims/warrior_spine/idle.anim.json';
import warriorAttack from '../../content/anims/warrior_spine/attack.anim.json';
import warriorHurt from '../../content/anims/warrior_spine/hurt.anim.json';
import warriorDie from '../../content/anims/warrior_spine/die.anim.json';
import warriorPickup from '../../content/anims/warrior_spine/pickup.anim.json';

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

import warriorAtlasJson from '../../public/assets/art/warrior_spine/warrior_spine_atlas.json';
import thiefAtlasJson from '../../public/assets/art/thief/thief_atlas.json';
import rangerAtlasJson from '../../public/assets/art/ranger/ranger_atlas.json';
import sorceressAtlasJson from '../../public/assets/art/sorceress/sorceress_atlas.json';
import goblinAtlasJson from '../../public/assets/art/goblin/goblin_atlas.json';

export type StageCharacterId = AllHostClassId | 'goblin';

interface CharacterBundle {
  rig: CompiledRig;
  clips: CompiledClip[];
  atlas: SpriteAtlas;
  imageUrl: string;
  renderer?: CanvasRigRenderer;
}

interface ActiveActor {
  id: StageCharacterId;
  player: RigPlayer;
  bundle: CharacterBundle;
  queue: string[];
  oneShotTimeLeft: number;
  isDead: boolean;
  spriteAttackVariant?: 'attack' | 'attack_heavy';
}

interface FloorDieParticle {
  id?: number;
  x: number; // normalized 0..1 of stage width
  y: number; // normalized 0..1 of stage height (ground plane)
  z: number; // normalized height above floor (>= 0)
  vx: number;
  vy: number;
  vz: number;
  rot: number;
  vrot: number;
  face: number; // final rolled face 1..6
  displayFace: number; // tumbles while airborne/rolling
  tumbleClock: number;
  size: number;
  settled: boolean;
  tint: 'bone' | 'ember' | 'steel' | 'hydra';
  pulseAge?: number; // >0 while pulsing on left-to-right trigger
}

interface FloatingCallout {
  text: string;
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  age: number;
  duration: number;
  color: string;
  small?: boolean;
}

interface ShockwaveVfx {
  x: number;
  y: number;
  age: number;
  duration: number;
  maxRadius: number;
  color: string;
}

interface SparkVfx {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  duration: number;
  size: number;
  color: string;
}

interface EnergyArcVfx {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  age: number;
  duration: number;
  color: string;
}

function assetUrl(relPath: string): string {
  const base = import.meta.env.BASE_URL || './';
  const prefix = base.endsWith('/') ? base : `${base}/`;
  return `${prefix}${relPath}`;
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
    imageRel: 'assets/art/warrior_spine/warrior_spine_atlas.png',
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

function drawBundleTo2D(
  ctx: CanvasRenderingContext2D,
  bundle: CharacterBundle,
  player: RigPlayer,
  rootScreenX: number,
  rootScreenY: number,
  scalePx: number,
  flipX: boolean,
): void {
  const atlasImg = getCachedImage(bundle.imageUrl);
  if (!atlasImg.complete || atlasImg.naturalWidth === 0) return;
  bundle.renderer ??= new CanvasRigRenderer(bundle.rig, bundle.atlas, atlasImg);
  bundle.renderer.drawAt(ctx, player.pose, rootScreenX, rootScreenY, scalePx, flipX, 1);
}

export class CombatStage {
  readonly root: HTMLDivElement;
  readonly diceArena: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly bgImg: HTMLImageElement;
  private readonly dieImgs: HTMLImageElement[];
  private forestBg: ForestRoomRenderer | null = null;
  private duneEngine: CombatDuneEngine | null = null;
  private readonly splashPanel: CombatSplashPanel;
  private lastDt = 0.016;

  private hostActor: ActiveActor | null = null;
  private enemyActor: ActiveActor | null = null;
  private floorDice: FloorDieParticle[] = [];
  private callouts: FloatingCallout[] = [];
  private shockwaves: ShockwaveVfx[] = [];
  private sparks: SparkVfx[] = [];
  private arcs: EnergyArcVfx[] = [];
  private active = false;
  private reducedMotion = false;
  private suppressHostDraw = false;
  private hideActorsForFloorMode = false;
  private disposed = false;
  private raf = 0;
  private lastTs = 0;
  private clock = 0;
  private seedCursor = 1;
  private sequenceToken = 0;

  constructor() {
    this.root = document.createElement('div');
    this.root.className = 'crypt-room-stage';
    this.root.dataset.testid = 'crypt-room-stage';

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'crypt-room-canvas';
    this.canvas.style.position = 'relative';
    this.canvas.style.zIndex = '2';
    this.canvas.width = 1280;
    this.canvas.height = 720;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Failed to initialize 2D context for CombatStage.');
    this.ctx = ctx;

    // WebGL2 PBR / Volumetric / SSR / CSM / GI / SSS / Anisotropic Dark Forest Pathway (Room 1)
    try {
      this.forestBg = new ForestRoomRenderer(assetUrl('assets/ui/room1_forest_bg.jpg'));
      this.root.appendChild(this.forestBg.canvas);
    } catch {
      this.forestBg = null;
    }

    // Transparent floor arena overlay hosting the 3-Tier Polyhedral Dune & Physics Hero Dice engine!
    this.diceArena = document.createElement('div');
    this.diceArena.className = 'dice-floor-arena';
    this.diceArena.dataset.testid = 'dice-floor-arena';
    try {
      this.duneEngine = new CombatDuneEngine();
      this.diceArena.appendChild(this.duneEngine.canvas);
    } catch {
      this.duneEngine = null;
    }

    this.splashPanel = new CombatSplashPanel();
    // Layer order: forest backdrop (0) -> dice strewn on the ground (1) -> battlers & VFX (2) -> splash (5)
    this.root.append(this.diceArena, this.canvas, this.splashPanel.root);

    this.bgImg = getCachedImage(assetUrl('assets/ui/room1_forest_bg.jpg'));
    this.dieImgs = [1, 2, 3, 4, 5, 6].map((n) => getCachedImage(assetUrl(`assets/ui/bone_die_${n}.png`)));
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
  }

  /** Suppresses built-in host canvas draw when an external live CutoutStage renders the host in-room. */
  setSuppressHostDraw(suppress: boolean): void {
    this.suppressHostDraw = suppress;
  }

  /** Hides combat actors & dice during Floor Mode so only the live forest backdrop renders behind the grave scene. */
  setHideActorsForFloorMode(hide: boolean): void {
    this.hideActorsForFloorMode = hide;
    this.diceArena.style.visibility = hide ? 'hidden' : '';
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
      if (hostClass === 'sorceress') {
        preloadSpriteSheetCharacter('sorceress');
        preloadHybridCharacterPoses(hostClass);
      } else if (hostClass === 'warrior') {
        preloadSpriteSheetCharacter('warrior');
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
      this.sequenceToken += 1;
      this.floorDice = [];
      this.duneEngine?.clear();
      this.callouts = [];
      this.shockwaves = [];
      this.sparks = [];
      this.arcs = [];
      this.hostActor.isDead = false;
      this.enemyActor.isDead = false;
      this.hostActor.player.play('idle', 0);
      this.enemyActor.player.play('idle', 0);
    }
    if (this.active) this.drawFrame();
  }

  private waitMs(ms: number, token: number): Promise<void> {
    if (this.reducedMotion || ms <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      window.setTimeout(() => {
        resolve();
      }, ms);
    }).then(() => {
      if (this.disposed || token !== this.sequenceToken) return;
    });
  }

  private getClipDurationMs(actor: ActiveActor | null, clipId: string): number {
    if (!actor) return 350;
    if (actor.id === 'warrior') {
      const spriteId = (clipId === 'attack' ? (actor.spriteAttackVariant ?? 'attack') : clipId) as SpriteSheetClipId;
      return Math.round(getSpriteSheetClipDuration('warrior', spriteId) * 1000);
    }
    if (actor.id === 'sorceress' && hasSpriteSheetClip('sorceress', clipId as SpriteSheetClipId)) {
      return Math.round(getSpriteSheetClipDuration('sorceress', clipId as SpriteSheetClipId) * 1000);
    }
    const clip = actor.player.getClip(clipId);
    return Math.round((clip?.duration ?? 0.55) * 1000);
  }

  private spawnDieCalcVfx(x: number, y: number, kind: 'attack' | 'parry' | 'hydra', targetX?: number, targetY?: number): void {
    if (this.reducedMotion) return;
    const color = kind === 'hydra' ? '#5ef59b' : kind === 'parry' ? '#70c4ff' : '#ffab4c';
    const sparkColor = kind === 'hydra' ? '#b8ffd6' : kind === 'parry' ? '#ccebff' : '#ffe0a3';

    this.shockwaves.push({
      x,
      y,
      age: 0,
      duration: 0.48,
      maxRadius: kind === 'hydra' ? 56 : 40,
      color,
    });

    const sparkCount = kind === 'hydra' ? 16 : 10;
    for (let i = 0; i < sparkCount; i += 1) {
      const ang = (i / sparkCount) * Math.PI * 2 + (x * 13);
      const spd = 0.08 + (i % 4) * 0.045;
      this.sparks.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 0.09,
        age: 0,
        duration: 0.42 + (i % 3) * 0.1,
        size: 2.2 + (i % 3) * 1.1,
        color: i % 2 === 0 ? color : sparkColor,
      });
    }

    if (targetX !== undefined && targetY !== undefined) {
      this.arcs.push({
        x1: x,
        y1: y,
        x2: targetX,
        y2: targetY,
        age: 0,
        duration: 0.36,
        color,
      });
    }
  }

  /**
   * Full choreographed Cast Turn sequence:
   *   1. Throws all placed Attack & Parry dice onto the crypt floor at once
   *   2. Triggers each die left-to-right (VFX shockwave + sparks + arc + floating number + odometer tick)
   *   3. Player acts first (Attack animation -> Enemy hurt/die -> wait for completion)
   *   4. Monster acts next (Enemy attack -> Parry/Host hurt/die -> wait for completion)
   */
  async playCastSequence(options: {
    triggers: readonly CastDieTrigger[];
    hostAttacked: boolean;
    hostHurt: boolean;
    hostDied: boolean;
    enemyAttacked: boolean;
    enemyHurt: boolean;
    enemyDied: boolean;
    attackDamageLabel?: string;
    parryLabel?: string;
    hostDamageLabel?: string;
    steelDamageLabel?: string;
    bladeHeat?: number;
    monolithDetonation?: boolean;
    jackpotSpillCount?: number;
    onDieTrigger?: (trigger: CastDieTrigger) => void;
    onPlayerStrikeImpact?: () => void;
    onEnemyStrikeImpact?: () => void;
  }): Promise<void> {
    const token = ++this.sequenceToken;
    const isStale = () => this.disposed || token !== this.sequenceToken;

    // 1. Throw all placed (non-clone) Hero Dice into the 3D WebGL2 Polyhedral Physics Engine!
    const particleByDieId = new Map<number, FloorDieParticle>();
    const baseTriggers = options.triggers.filter((t) => !t.isClone);
    const n = Math.max(1, baseTriggers.length);
    const heroSpecs: HeroDieThrowSpec[] = [];
    for (let i = 0; i < baseTriggers.length; i += 1) {
      const trig = baseTriggers[i];
      const frac = n === 1 ? 0.5 : i / (n - 1);
      const startX = 0.30 + frac * 0.40;
      const targetY = 0.69 + (i % 3) * 0.025;
      const face = Math.max(1, Math.min(6, ((Math.trunc(trig.rolledValue) - 1) % 6 + 6) % 6 + 1));
      const tint: CombatDieTint =
        trig.kind === 'hydra'
          ? 'hydra'
          : trig.tray === 'parry'
            ? 'steel'
            : (options.bladeHeat ?? 0) > 0
              ? 'ember'
              : 'bone';

      heroSpecs.push({
        faces: trig.faces,
        rolledValue: trig.rolledValue,
        tint,
        targetNormX: startX,
        scaleBoost: trig.kind === 'hydra' ? 1.18 : 1.0,
      });

      const p: FloorDieParticle = {
        id: trig.dieId,
        x: startX,
        y: targetY,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rot: 0,
        vrot: 0,
        face,
        displayFace: face,
        tumbleClock: 0,
        size: trig.kind === 'hydra' ? 25 : 22,
        settled: true,
        tint: tint === 'bone' || tint === 'ember' || tint === 'steel' || tint === 'hydra' ? tint : 'bone',
      };
      particleByDieId.set(trig.dieId, p);
    }
    this.duneEngine?.throwHeroDice(heroSpecs);

    // Wait for thrown dice to arc, bounce, tumble across faces, and roll to a stop on the muddy road
    await this.waitMs(1020, token);
    if (isStale()) return;

    // 2. Trigger each die in exact left-to-right placement order at a clear, readable cadence!
    const perDieMs = options.triggers.length > 14 ? 220 : options.triggers.length > 8 ? 290 : 380;
    for (let i = 0; i < options.triggers.length; i += 1) {
      if (isStale()) return;
      const trig = options.triggers[i];
      const particle = particleByDieId.get(trig.dieId);

      // When a Hydra die triggers, erupt its `n` subsequent clone dice physically out of its position!
      if (trig.kind === 'hydra') {
        const originX = particle ? particle.x : 0.44;
        const originY = particle ? particle.y : 0.62;
        const cloneBatch: CastDieTrigger[] = [];
        for (let k = i + 1; k < options.triggers.length && options.triggers[k].isClone; k += 1) {
          cloneBatch.push(options.triggers[k]);
        }
        if (cloneBatch.length > 0) {
          const cloneFaces = cloneBatch[0].faces;
          const cloneTint: CombatDieTint = trig.tray === 'parry' ? 'steel' : 'hydra';
          if (cloneBatch.length <= 36) {
            // Throw individual physics-based 3D GLB Hero Dice with their rolled values facing camera!
            const cloneSpecs: HeroDieThrowSpec[] = cloneBatch.map((cloneTrig, c) => {
              const frac = cloneBatch.length === 1 ? 0 : (c / (cloneBatch.length - 1) - 0.5) * 0.28;
              return {
                faces: cloneTrig.faces,
                rolledValue: cloneTrig.rolledValue,
                tint: cloneTint,
                targetNormX: Math.max(0.24, Math.min(0.76, originX + frac)),
                scaleBoost: 0.92,
              };
            });
            this.duneEngine?.throwHeroDice(cloneSpecs);
          } else {
            this.duneEngine?.pourCloneWave(cloneBatch.length, cloneFaces, cloneTint, originX);
          }
        }
        if (particle) {
          particle.pulseAge = 0.001;
          particle.displayFace = particle.face;
        }
        this.spawnDieCalcVfx(originX, originY, 'hydra');
        this.callouts.push({
          text: trig.label,
          x: originX,
          y: originY - 0.055,
          age: 0,
          duration: 1.35,
          color: '#5ef59b',
          small: true,
        });
        options.onDieTrigger?.(trig);

        // Track anchor coordinates for each Hydra clone's floating callout & VFX arc.
        // Only spawn 2D fallback floorDice if the 3D WebGL2 duneEngine is unavailable.
        for (let c = 0; c < cloneBatch.length; c += 1) {
          const cloneTrig = cloneBatch[c];
          const angle = ((c + 0.5) / Math.max(1, cloneBatch.length)) * Math.PI * 2;
          const cFace = Math.max(1, Math.min(6, ((Math.trunc(cloneTrig.rolledValue) - 1) % 6 + 6) % 6 + 1));
          const cx = originX + Math.cos(angle) * 0.018;
          const cy = originY + Math.sin(angle) * 0.012;
          const cp: FloorDieParticle = {
            id: cloneTrig.dieId,
            x: cx,
            y: cy,
            z: this.reducedMotion ? 0 : 0.09,
            vx: this.reducedMotion ? 0 : Math.cos(angle) * (0.16 + (c % 3) * 0.04),
            vy: this.reducedMotion ? 0 : Math.sin(angle) * 0.08,
            vz: this.reducedMotion ? 0 : 0.44 + (c % 2) * 0.1,
            rot: angle,
            vrot: this.reducedMotion ? 0 : (c % 2 === 0 ? 12 : -12),
            face: cFace,
            displayFace: cFace,
            tumbleClock: 0,
            size: 21,
            settled: this.reducedMotion,
            tint: 'hydra',
          };
          if (!this.duneEngine) {
            this.floorDice.push(cp);
          }
          particleByDieId.set(cloneTrig.dieId, cp);
          this.spawnDieCalcVfx(originX, originY, 'hydra', originX + Math.cos(angle) * 0.08, originY + Math.sin(angle) * 0.05);
        }
        if (this.floorDice.length > 260) {
          this.floorDice.splice(0, this.floorDice.length - 260);
        }
        // Pause clearly so player watches the Hydra clones burst, bounce, and land before rolling!
        await this.waitMs(cloneBatch.length > 0 ? 540 : perDieMs, token);
        continue;
      }

      const px = particle ? particle.x : 0.48;
      const py = particle ? particle.y : 0.62;
      if (particle) {
        particle.pulseAge = 0.001;
        particle.displayFace = particle.face;
      }
      const vfxKind = trig.isClone ? 'hydra' : trig.tray === 'parry' ? 'parry' : 'attack';
      // Arc energy from the calculating die toward its tray odometer (left = Attack, right = Defense)
      const odoX = trig.tray === 'parry' ? 0.82 : 0.18;
      const odoY = 0.78;
      this.spawnDieCalcVfx(px, py, vfxKind, odoX, odoY);
      this.callouts.push({
        text: trig.label,
        x: px,
        y: py - 0.048,
        age: 0,
        duration: 1.25,
        color: trig.isClone ? '#7cffb2' : trig.tray === 'parry' ? '#86ccff' : '#ff9b72',
        small: true,
      });
      options.onDieTrigger?.(trig);
      await this.waitMs(perDieMs, token);
    }
    if (isStale()) return;

    // Clear beat so the player can read the final odometer totals before the swing!
    if (options.jackpotSpillCount && options.jackpotSpillCount > 0) {
      // Golden Act 2 Jackpot Spill eruption right into the 3D polyhedral dune!
      const visualSpill = Math.min(1800, Math.max(24, options.jackpotSpillCount * 8));
      this.duneEngine?.pourCloneWave(visualSpill, 6, 'ember', 0.5);
      this.spawnDieCalcVfx(0.5, 0.54, 'hydra', 0.5, 0.25);
      this.callouts.push({
        text: `🎰 JACKPOT SPILL! +${options.jackpotSpillCount} DICE`,
        x: 0.5,
        y: 0.36,
        age: 0,
        duration: 1.75,
        color: '#ffe066',
      });
      await this.waitMs(650, token);
      if (isStale()) return;
    }

    if (options.monolithDetonation) {
      // Seismic Monolith Die drop (colossal obsidian-gold die slamming into the dune!)
      this.duneEngine?.throwHeroDice([
        { faces: 20, tint: 'ember', targetNormX: 0.52, scaleBoost: 2.6 },
      ]);
      this.spawnDieCalcVfx(0.52, 0.58, 'attack', 0.72, 0.52);
      this.callouts.push({
        text: '🪨 MONOLITH ×2 DETONATION!',
        x: 0.52,
        y: 0.42,
        age: 0,
        duration: 1.55,
        color: '#ff9248',
      });
      await this.waitMs(520, token);
      if (isStale()) return;
    }

    await this.waitMs(440, token);
    if (isStale()) return;

    // 3. Player acts FIRST (wait for Host attack + Enemy reaction to finish!)
    if (options.hostAttacked && this.hostActor) {
      const useHeavy = this.hostActor.id === 'warrior' && ((options.bladeHeat ?? 0) > 0 || options.enemyDied);
      this.hostActor.spriteAttackVariant = useHeavy ? 'attack_heavy' : 'attack';
      this.queueClips(this.hostActor, ['attack']);
      const atkMs = this.getClipDurationMs(this.hostActor, 'attack');

      const impactDelay = Math.min(280, Math.round(atkMs * 0.45));
      await this.waitMs(impactDelay, token);
      if (isStale()) return;

      options.onPlayerStrikeImpact?.();
      if (!this.reducedMotion) {
        this.splashPanel.trigger({
          attackerId: this.hostActor.id,
          enemyId: this.enemyActor?.id ?? 'goblin',
          damageLabel: options.attackDamageLabel,
          isCrit: (options.bladeHeat ?? 0) > 0 || options.enemyDied || Boolean(options.monolithDetonation),
          durationMs: 1550,
        });
      }
      if (options.attackDamageLabel) {
        this.callouts.push({
          text: options.attackDamageLabel,
          x: 0.72,
          y: 0.49,
          age: 0,
          duration: 1.2,
          color: (options.bladeHeat ?? 0) > 0 ? '#ffab4c' : '#ff7b72',
        });
      }
      if (this.enemyActor) {
        if (options.enemyDied) {
          this.enemyActor.isDead = true;
          this.queueClips(this.enemyActor, ['die']);
        } else if (options.enemyHurt) {
          this.queueClips(this.enemyActor, ['hurt']);
        }
      }

      const enemyReactMs = this.enemyActor
        ? this.getClipDurationMs(this.enemyActor, options.enemyDied ? 'die' : 'hurt')
        : 380;
      const splashHoldMs = this.reducedMotion ? 0 : 1550;
      const waitAfterImpact = Math.max(atkMs - impactDelay, enemyReactMs, splashHoldMs) + 260;
      await this.waitMs(waitAfterImpact, token);
      if (isStale()) return;
    }

    // 4. Monster acts NEXT (only if alive; wait for Monster attack + Host reaction to finish!)
    if (options.enemyAttacked && !options.enemyDied && this.enemyActor) {
      this.queueClips(this.enemyActor, ['attack']);
      const enemyAtkMs = this.getClipDurationMs(this.enemyActor, 'attack');
      const impactDelay = Math.min(300, Math.round(enemyAtkMs * 0.48));

      await this.waitMs(impactDelay, token);
      if (isStale()) return;

      options.onEnemyStrikeImpact?.();
      if (options.hostDamageLabel) {
        this.callouts.push({
          text: options.hostDamageLabel,
          x: 0.25,
          y: 0.42,
          age: 0,
          duration: 1.35,
          color: '#ff4b5c',
        });
      }
      if (options.steelDamageLabel) {
        this.callouts.push({
          text: options.steelDamageLabel,
          x: 0.34,
          y: 0.48,
          age: 0,
          duration: 1.35,
          color: '#5ec8ff',
        });
      }
      if (options.parryLabel && !options.steelDamageLabel) {
        this.callouts.push({
          text: options.parryLabel,
          x: 0.30,
          y: 0.37,
          age: 0,
          duration: 1.2,
          color: '#86ccff',
        });
      }
      if (this.hostActor) {
        if (options.hostDied) {
          this.hostActor.isDead = true;
          this.queueClips(this.hostActor, ['die']);
        } else if (options.hostHurt) {
          this.queueClips(this.hostActor, ['hurt']);
        }
      }

      const hostReactMs =
        this.hostActor && (options.hostDied || options.hostHurt)
          ? this.getClipDurationMs(this.hostActor, options.hostDied ? 'die' : 'hurt')
          : 320;
      const waitAfterImpact = Math.max(enemyAtkMs - impactDelay, hostReactMs) + 320;
      await this.waitMs(waitAfterImpact, token);
    }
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
      if (beat.hostAttacked) {
        const useHeavy = this.hostActor.id === 'warrior' && ((beat.bladeHeat ?? 0) > 0 || beat.enemyDied);
        this.hostActor.spriteAttackVariant = useHeavy ? 'attack_heavy' : 'attack';
        seq.push('attack');
      }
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
        y: 0.61 + r2 * 0.06,
        z: this.reducedMotion ? 0 : 0.14 + r2 * 0.05,
        vx: this.reducedMotion ? 0 : (r1 - 0.5) * 0.18,
        vy: this.reducedMotion ? 0 : (r2 - 0.5) * 0.08,
        vz: this.reducedMotion ? 0 : 0.35 + r2 * 0.15,
        rot: (r1 - 0.5) * 1.4,
        vrot: this.reducedMotion ? 0 : (r2 - 0.5) * 10,
        face,
        displayFace: face,
        tumbleClock: 0,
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
    const clipDur =
      actor.id === 'warrior' && (next === 'attack' || next === 'hurt' || next === 'pickup' || next === 'die')
        ? getSpriteSheetClipDuration('warrior', next as SpriteSheetClipId)
        : clip.duration;
    actor.oneShotTimeLeft = isDie ? 0 : Math.max(0.25, clipDur);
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

    // 2.5D Rigid-body dice physics (2 substeps/frame: parabolic gravity, stone bounce,
    // die-to-die elastic collisions, angular spin transfer, wall bounds & airborne face tumbling).
    const substeps = 2;
    const sdt = dt / substeps;
    const gravity = 2.9;
    const minX = 0.24;
    const maxX = 0.76;
    const minY = 0.575;
    const maxY = 0.705;

    for (const d of this.floorDice) {
      if (d.pulseAge !== undefined && d.pulseAge > 0) {
        d.pulseAge += dt;
        if (d.pulseAge >= 0.42) d.pulseAge = 0;
      }
    }

    for (let s = 0; s < substeps; s += 1) {
      for (const d of this.floorDice) {
        if (d.settled) continue;
        d.vz -= gravity * sdt;
        d.x += d.vx * sdt;
        d.y += d.vy * sdt;
        d.z += d.vz * sdt;
        d.rot += d.vrot * sdt;

        // Tumble displayed face while airborne or rolling fast
        const speedSq = d.vx * d.vx + d.vy * d.vy + d.vz * d.vz;
        if (d.z > 0.015 || speedSq > 0.025) {
          d.tumbleClock += sdt;
          if (d.tumbleClock >= 0.055) {
            d.tumbleClock = 0;
            d.displayFace = (d.displayFace % 6) + 1;
          }
        } else {
          d.displayFace = d.face;
        }

        // Stone floor bounce & friction
        if (d.z <= 0) {
          d.z = 0;
          if (Math.abs(d.vz) > 0.08) {
            d.vz = -d.vz * 0.44;
            d.vx *= 0.76;
            d.vy *= 0.76;
            d.vrot *= 0.72;
          } else {
            d.vz = 0;
            d.vx *= Math.pow(0.08, sdt);
            d.vy *= Math.pow(0.08, sdt);
            d.vrot *= Math.pow(0.06, sdt);
          }
        }

        // Crypt pillar & floor boundaries
        if (d.x < minX) {
          d.x = minX;
          d.vx = Math.abs(d.vx) * 0.55;
        } else if (d.x > maxX) {
          d.x = maxX;
          d.vx = -Math.abs(d.vx) * 0.55;
        }
        if (d.y < minY) {
          d.y = minY;
          d.vy = Math.abs(d.vy) * 0.55;
        } else if (d.y > maxY) {
          d.y = maxY;
          d.vy = -Math.abs(d.vy) * 0.55;
        }

        if (d.z === 0 && Math.abs(d.vz) < 0.01 && d.vx * d.vx + d.vy * d.vy < 0.0004 && Math.abs(d.vrot) < 0.15) {
          d.settled = true;
          d.vx = 0;
          d.vy = 0;
          d.vz = 0;
          d.vrot = 0;
          d.displayFace = d.face;
        }
      }

      // Elastic die-to-die rigid-body collisions on the crypt floor
      const len = this.floorDice.length;
      for (let i = 0; i < len; i += 1) {
        const a = this.floorDice[i];
        for (let j = i + 1; j < len; j += 1) {
          const b = this.floorDice[j];
          if (a.settled && b.settled) continue;
          if (Math.abs(a.z - b.z) > 0.055) continue;
          const dx = b.x - a.x;
          const dy = (b.y - a.y) * 1.65; // perspective foreshortening on floor plane
          const minDist = (a.size + b.size) * 0.00048;
          const distSq = dx * dx + dy * dy;
          if (distSq > 1e-8 && distSq < minDist * minDist) {
            const dist = Math.sqrt(distSq);
            const nx = dx / dist;
            const ny = dy / dist;
            const overlap = (minDist - dist) * 0.5;
            a.x -= nx * overlap;
            a.y -= (ny * overlap) / 1.65;
            b.x += nx * overlap;
            b.y += (ny * overlap) / 1.65;

            const rvx = b.vx - a.vx;
            const rvy = (b.vy - a.vy) * 1.65;
            const relNormal = rvx * nx + rvy * ny;
            if (relNormal < 0) {
              const restitution = 0.45;
              const jImp = -(1 + restitution) * relNormal * 0.5;
              a.vx -= jImp * nx;
              a.vy -= (jImp * ny) / 1.65;
              b.vx += jImp * nx;
              b.vy += (jImp * ny) / 1.65;
              a.vrot -= jImp * 18;
              b.vrot += jImp * 18;
              a.settled = false;
              b.settled = false;
            }
          }
        }
      }
    }

    for (let i = this.callouts.length - 1; i >= 0; i -= 1) {
      this.callouts[i].age += dt;
      if (this.callouts[i].age >= this.callouts[i].duration) {
        this.callouts.splice(i, 1);
      }
    }
    for (let i = this.shockwaves.length - 1; i >= 0; i -= 1) {
      this.shockwaves[i].age += dt;
      if (this.shockwaves[i].age >= this.shockwaves[i].duration) {
        this.shockwaves.splice(i, 1);
      }
    }
    for (let i = this.sparks.length - 1; i >= 0; i -= 1) {
      const sp = this.sparks[i];
      sp.age += dt;
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.vy += 0.45 * dt;
      if (sp.age >= sp.duration) {
        this.sparks.splice(i, 1);
      }
    }
    for (let i = this.arcs.length - 1; i >= 0; i -= 1) {
      this.arcs[i].age += dt;
      if (this.arcs[i].age >= this.arcs[i].duration) {
        this.arcs.splice(i, 1);
      }
    }

    this.lastDt = dt;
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

    // 1. Room 1: Dark Forest Pathway WebGL2 PBR/Volumetric/SSR/CSM/GI/SSS/Anisotropic backdrop
    if (this.forestBg) {
      this.forestBg.render(this.lastDt, cssW, cssH, this.reducedMotion);
    } else if (this.bgImg.complete && this.bgImg.naturalWidth > 0) {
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
      grad.addColorStop(0, '#181e1c');
      grad.addColorStop(1, '#07080a');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, cssW, cssH);
    }

    if (this.hideActorsForFloorMode) {
      return;
    }

    // Ground plane aligned to the dark muddy dirt path well above the Attack & Parry trays.
    const groundY = cssH * 0.585;
    const goblinGroundY = groundY - cssH * 0.035;
    const hostX = cssW * 0.27;
    const enemyX = cssW * 0.725;

    // 2. Grounded contact shadows beneath both characters.
    ctx.save();
    for (const [cx, cy, rx, ry] of [
      [hostX, groundY + 4, cssW * 0.068, cssH * 0.022],
      [enemyX, goblinGroundY + 4, cssW * 0.056, cssH * 0.019],
    ] as const) {
      const shadow = ctx.createRadialGradient(cx, cy, 2, cx, cy, rx);
      shadow.addColorStop(0, 'rgba(0, 0, 0, 0.66)');
      shadow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = shadow;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // 3. Persistent physical bone & hydra dice resting/bouncing on the stone floor.
    for (const d of this.floorDice) {
      const img = this.dieImgs[(d.displayFace || d.face) - 1];
      if (!img || !img.complete || img.naturalWidth === 0) continue;
      const pulseT = d.pulseAge && d.pulseAge > 0 ? Math.sin(Math.min(1, d.pulseAge / 0.42) * Math.PI) : 0;
      const zLiftPx = d.z * cssH * 0.55;
      const px = d.x * cssW;
      const groundPy = d.y * cssH;
      const py = groundPy - zLiftPx - pulseT * 10 * (cssH / 720);
      const sz = d.size * (cssH / 720) * (1 + d.z * 0.55 + pulseT * 0.35);

      // Grounded drop shadow scales & softens with height z above floor
      ctx.save();
      ctx.translate(px, groundPy + sz * 0.28);
      const shadowScale = Math.max(0.45, 1 - d.z * 1.4);
      ctx.fillStyle = `rgba(0, 0, 0, ${(0.48 * shadowScale).toFixed(2)})`;
      ctx.beginPath();
      ctx.ellipse(0, 0, sz * 0.46 * shadowScale, sz * 0.17 * shadowScale, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.translate(px, py);
      if (d.tint === 'hydra') {
        ctx.shadowColor = 'rgba(74, 245, 138, 0.85)';
        ctx.shadowBlur = 10;
      }
      if (pulseT > 0.05) {
        ctx.strokeStyle =
          d.tint === 'hydra'
            ? `rgba(94, 245, 155, ${(pulseT * 0.95).toFixed(2)})`
            : d.tint === 'steel'
              ? `rgba(134, 204, 255, ${(pulseT * 0.9).toFixed(2)})`
              : `rgba(255, 171, 76, ${(pulseT * 0.9).toFixed(2)})`;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(0, 0, sz * 0.75, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.rotate(d.rot);
      ctx.drawImage(img, -sz * 0.5, -sz * 0.5, sz, sz);
      ctx.restore();
    }

    // 3b. Dice calculation VFX: additive shockwave rings, energy tether arcs, and spark bursts!
    if (this.shockwaves.length > 0 || this.arcs.length > 0 || this.sparks.length > 0) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (const sw of this.shockwaves) {
        const t = Math.min(1, sw.age / sw.duration);
        const radius = sw.maxRadius * (cssH / 720) * (0.25 + 0.75 * Math.sqrt(t));
        ctx.globalAlpha = Math.max(0, (1 - t) * 0.85);
        ctx.strokeStyle = sw.color;
        ctx.lineWidth = Math.max(1.5, 4.5 * (1 - t));
        ctx.beginPath();
        ctx.arc(sw.x * cssW, sw.y * cssH, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
      for (const arc of this.arcs) {
        const t = Math.min(1, arc.age / arc.duration);
        ctx.globalAlpha = Math.max(0, (1 - t) * 0.85);
        ctx.strokeStyle = arc.color;
        ctx.lineWidth = Math.max(1.2, 3.2 * (1 - t));
        const x1 = arc.x1 * cssW;
        const y1 = arc.y1 * cssH;
        const x2 = arc.x2 * cssW;
        const y2 = arc.y2 * cssH;
        const mx = (x1 + x2) * 0.5;
        const my = Math.min(y1, y2) - 42 * (cssH / 720);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.quadraticCurveTo(mx, my, x2, y2);
        ctx.stroke();
      }
      for (const sp of this.sparks) {
        const t = Math.min(1, sp.age / sp.duration);
        ctx.globalAlpha = Math.max(0, 1 - t);
        ctx.fillStyle = sp.color;
        ctx.beginPath();
        ctx.arc(sp.x * cssW, sp.y * cssH, sp.size * (cssH / 720) * (1 - t * 0.5), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // 4. Skeletal character rigs standing grounded on the crypt flagstones!
    const hostScale = (cssH / 720) * 0.44;
    const goblinScale = (cssH / 720) * 0.50;

    if (this.hostActor && !this.suppressHostDraw) {
      let drewCustom = false;
      if (this.hostActor.id === 'warrior') {
        const rawClip = this.hostActor.player.currentClipId ?? 'idle';
        const clipId = (rawClip === 'attack' ? (this.hostActor.spriteAttackVariant ?? 'attack') : rawClip) as SpriteSheetClipId;
        drewCustom = drawSpriteSheetCharacterTo2D(
          ctx,
          'warrior',
          clipId,
          this.hostActor.player.time,
          hostX,
          groundY + 10,
          cssH * 0.37,
          false,
          this.reducedMotion,
        );
      } else if (this.hostActor.id === 'sorceress') {
        const rawClip = this.hostActor.player.currentClipId ?? 'idle';
        if (hasSpriteSheetClip('sorceress', rawClip as SpriteSheetClipId)) {
          drewCustom = drawSpriteSheetCharacterTo2D(
            ctx,
            'sorceress',
            rawClip as SpriteSheetClipId,
            this.hostActor.player.time,
            hostX,
            groundY + 10,
            cssH * 0.37,
            false,
            this.reducedMotion,
          );
        }
        if (!drewCustom) {
          const clipId = rawClip as HybridClipId;
          const eqMode = this.hostActor.player instanceof EquipmentRigPlayer
            ? this.hostActor.player.selectedEquipment
            : 'one-hand';
          const sample = evaluateHybridPose(clipId, this.hostActor.player.time, eqMode, this.reducedMotion);
          drewCustom = drawHybridCharacterTo2D(ctx, this.hostActor.id, sample, hostX, groundY + 4, cssH * 0.40, false);
        }
      }
      if (!drewCustom) {
        const actorScale = this.hostActor.id === 'warrior' ? (cssH / 720) * 0.62 : hostScale;
        const actorGround = this.hostActor.id === 'warrior' ? groundY + 6 : groundY;
        drawBundleTo2D(ctx, this.hostActor.bundle, this.hostActor.player, hostX, actorGround, actorScale, false);
      }
    }

    if (this.enemyActor) {
      drawBundleTo2D(ctx, this.enemyActor.bundle, this.enemyActor.player, enemyX, goblinGroundY, goblinScale, true);
    }

    // 5. Crisp floating combat callouts & small per-die trigger numbers in Bebas Neue.
    if (this.callouts.length > 0) {
      ctx.save();
      ctx.textAlign = 'center';
      for (const c of this.callouts) {
        const t = Math.min(1, c.age / c.duration);
        const alpha = t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3;
        const rise = this.reducedMotion ? 0 : t * cssH * (c.small ? 0.05 : 0.07);
        const fontPx = Math.round(cssH * (c.small ? 0.028 : 0.045));
        ctx.font = `700 ${fontPx}px "Bebas Neue", Impact, sans-serif`;
        const x = c.x * cssW;
        const y = c.y * cssH - rise;
        ctx.globalAlpha = Math.max(0, alpha);
        ctx.lineWidth = c.small ? 3 : 4;
        ctx.strokeStyle = 'rgba(10, 8, 12, 0.92)';
        ctx.strokeText(c.text, x, y);
        ctx.fillStyle = c.color;
        ctx.fillText(c.text, x, y);
      }
      ctx.restore();
    }

    // 6. Step & render the 3-Tier Polyhedral Dune & Physics Hero Dice WebGL2 canvas
    this.duneEngine?.stepAndRender(this.lastDt, cssW, cssH);

    // 7. Foreground outlines of dark forest trees, overhanging gnarled limbs & shrubs (deep-forest parallax depth).
    this.drawForegroundForestSilhouettes(ctx, cssW, cssH);

    // Soft bottom floor vignette so the bottom actions dock blends diegetically into the muddy forest edge.
    const bottomGrad = ctx.createLinearGradient(0, cssH * 0.75, 0, cssH);
    bottomGrad.addColorStop(0, 'rgba(6, 7, 9, 0)');
    bottomGrad.addColorStop(1, 'rgba(5, 6, 8, 0.88)');
    ctx.fillStyle = bottomGrad;
    ctx.fillRect(0, cssH * 0.75, cssW, cssH * 0.25);
  }

  private drawForegroundForestSilhouettes(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const sway = this.reducedMotion ? 0 : Math.sin(this.clock * 1.15) * (w * 0.004);
    const flash = this.forestBg?.getFlashState() ?? { intensity: 0, colorCss: 'rgba(225,238,255,1)' };

    ctx.save();
    ctx.fillStyle = '#050608';

    // Left foreground gnarled tree trunk & overhanging thorny limb
    ctx.beginPath();
    ctx.moveTo(0, h);
    ctx.lineTo(0, 0);
    ctx.lineTo(w * 0.12 + sway, 0);
    ctx.quadraticCurveTo(w * 0.07 + sway * 0.6, h * 0.12, w * 0.055, h * 0.28);
    ctx.quadraticCurveTo(w * 0.095 + sway * 0.8, h * 0.22, w * 0.145 + sway, h * 0.18);
    ctx.quadraticCurveTo(w * 0.08 + sway * 0.5, h * 0.29, w * 0.048, h * 0.36);
    ctx.lineTo(w * 0.042, h * 0.68);
    ctx.quadraticCurveTo(w * 0.07, h * 0.78, w * 0.115, h * 0.84);
    ctx.lineTo(w * 0.06, h);
    ctx.closePath();
    ctx.fill();

    // Right foreground gnarled tree trunk & dark bough
    ctx.beginPath();
    ctx.moveTo(w, h);
    ctx.lineTo(w, 0);
    ctx.lineTo(w * 0.88 - sway, 0);
    ctx.quadraticCurveTo(w * 0.925 - sway * 0.6, h * 0.14, w * 0.945, h * 0.31);
    ctx.quadraticCurveTo(w * 0.895 - sway * 0.8, h * 0.24, w * 0.84 - sway, h * 0.2);
    ctx.quadraticCurveTo(w * 0.91 - sway * 0.5, h * 0.32, w * 0.952, h * 0.4);
    ctx.lineTo(w * 0.958, h * 0.7);
    ctx.quadraticCurveTo(w * 0.925, h * 0.8, w * 0.875, h * 0.86);
    ctx.lineTo(w * 0.93, h);
    ctx.closePath();
    ctx.fill();

    // Foreground jagged forest shrubs & fern/bramble silhouettes framing bottom-left & bottom-right
    const drawShrubCluster = (cx: number, baseY: number, scaleX: number, dir: 1 | -1) => {
      ctx.beginPath();
      ctx.moveTo(cx - dir * w * 0.09 * scaleX, baseY);
      ctx.quadraticCurveTo(cx - dir * w * 0.05 * scaleX + sway * 0.5, baseY - h * 0.11, cx - dir * w * 0.01 * scaleX + sway, baseY - h * 0.15);
      ctx.quadraticCurveTo(cx + dir * w * 0.015 * scaleX + sway * 0.7, baseY - h * 0.09, cx + dir * w * 0.045 * scaleX + sway, baseY - h * 0.13);
      ctx.quadraticCurveTo(cx + dir * w * 0.075 * scaleX + sway * 0.5, baseY - h * 0.06, cx + dir * w * 0.11 * scaleX, baseY);
      ctx.closePath();
      ctx.fill();
    };
    drawShrubCluster(w * 0.06, h * 0.98, 1.15, 1);
    drawShrubCluster(w * 0.15, h * 1.0, 0.85, 1);
    drawShrubCluster(w * 0.94, h * 0.98, 1.15, -1);
    drawShrubCluster(w * 0.85, h * 1.0, 0.85, -1);

    // Subtle rim-light outline catch on the foreground shrubs & trunks during distant lightning flashes
    if (flash.intensity > 0.04) {
      ctx.strokeStyle = flash.colorCss;
      ctx.globalAlpha = Math.min(0.28, flash.intensity * 0.34);
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    ctx.restore();
  }

  dispose(): void {
    this.disposed = true;
    this.setActive(false);
    this.forestBg?.dispose();
    this.forestBg = null;
    this.duneEngine?.dispose();
    this.duneEngine = null;
    this.splashPanel.dispose();
    this.root.remove();
  }
}
