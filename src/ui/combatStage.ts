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
  y: number; // normalized 0..1 of stage height
  vx: number;
  vy: number;
  rot: number;
  vrot: number;
  face: number; // 1..6
  size: number;
  settled: boolean;
  tint: 'bone' | 'ember' | 'steel';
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
  private sequenceToken = 0;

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
      if (hostClass === 'sorceress') {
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
      this.callouts = [];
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
    const clip = actor.player.getClip(clipId);
    return Math.round((clip?.duration ?? 0.55) * 1000);
  }

  /**
   * Full choreographed Cast Turn sequence:
   *   1. Throws all placed Attack & Parry dice onto the crypt floor at once
   *   2. Triggers each die left-to-right (pulse + small floating number + odometer tick)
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
    bladeHeat?: number;
    onDieTrigger?: (trigger: CastDieTrigger) => void;
    onPlayerStrikeImpact?: () => void;
    onEnemyStrikeImpact?: () => void;
  }): Promise<void> {
    const token = ++this.sequenceToken;
    const isStale = () => this.disposed || token !== this.sequenceToken;

    // 1. Throw all cast dice onto the stone floor in left-to-right landing lanes
    const thrownParticles: FloorDieParticle[] = [];
    const n = Math.max(1, options.triggers.length);
    for (let i = 0; i < options.triggers.length; i += 1) {
      const trig = options.triggers[i];
      const frac = n === 1 ? 0.5 : i / (n - 1);
      const targetX = 0.35 + frac * 0.30;
      const face = Math.max(1, Math.min(6, ((Math.trunc(trig.rolledValue) - 1) % 6 + 6) % 6 + 1));
      const p: FloorDieParticle = {
        id: trig.dieId,
        x: targetX,
        y: this.reducedMotion ? 0.635 : 0.44 - (i % 3) * 0.025,
        vx: (frac - 0.5) * 0.05,
        vy: this.reducedMotion ? 0 : -0.14 - (i % 2) * 0.05,
        rot: (i - n * 0.5) * 0.45,
        vrot: this.reducedMotion ? 0 : (i % 2 === 0 ? 7 : -7),
        face,
        size: 23,
        settled: this.reducedMotion,
        tint: trig.tray === 'parry' ? 'steel' : (options.bladeHeat ?? 0) > 0 ? 'ember' : 'bone',
      };
      this.floorDice.push(p);
      thrownParticles.push(p);
    }
    if (this.floorDice.length > 240) {
      this.floorDice.splice(0, this.floorDice.length - 240);
    }

    // Wait for dice to bounce and settle on the flagstones
    await this.waitMs(340, token);
    if (isStale()) return;

    // 2. Trigger each die in exact left-to-right placement order
    const perDieMs = options.triggers.length > 8 ? 90 : 175;
    for (let i = 0; i < options.triggers.length; i += 1) {
      if (isStale()) return;
      const trig = options.triggers[i];
      const particle = thrownParticles[i];
      if (particle) {
        particle.pulseAge = 0.001;
        particle.settled = true;
        particle.vx = 0;
        particle.vy = 0;
        particle.vrot = 0;
      }
      this.callouts.push({
        text: trig.label,
        x: particle ? particle.x : 0.48,
        y: (particle ? particle.y : 0.62) - 0.045,
        age: 0,
        duration: 0.95,
        color: trig.tray === 'parry' ? '#86ccff' : '#ff9b72',
        small: true,
      });
      options.onDieTrigger?.(trig);
      await this.waitMs(perDieMs, token);
    }
    if (isStale()) return;

    // Brief beat so the player reads the final odometer total before the swing
    await this.waitMs(180, token);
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
        : 320;
      const waitAfterImpact = Math.max(atkMs - impactDelay, enemyReactMs) + 120;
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
      if (options.parryLabel) {
        this.callouts.push({
          text: options.parryLabel,
          x: 0.30,
          y: 0.43,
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
          : 260;
      const waitAfterImpact = Math.max(enemyAtkMs - impactDelay, hostReactMs) + 140;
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

    // Step tumbling bone dice particles resting into piles on the crypt flagstones.
    for (const d of this.floorDice) {
      if (d.pulseAge !== undefined && d.pulseAge > 0) {
        d.pulseAge += dt;
        if (d.pulseAge >= 0.42) d.pulseAge = 0;
      }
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
      const pulseT = d.pulseAge && d.pulseAge > 0 ? Math.sin(Math.min(1, d.pulseAge / 0.42) * Math.PI) : 0;
      const px = d.x * cssW;
      const py = d.y * cssH - pulseT * 10 * (cssH / 720);
      const sz = d.size * (cssH / 720) * (1 + pulseT * 0.35);
      ctx.save();
      ctx.translate(px, py);
      if (pulseT > 0.05) {
        ctx.strokeStyle = d.tint === 'steel' ? `rgba(134, 204, 255, ${(pulseT * 0.9).toFixed(2)})` : `rgba(255, 171, 76, ${(pulseT * 0.9).toFixed(2)})`;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(0, 0, sz * 0.72, 0, Math.PI * 2);
        ctx.stroke();
      }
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
        const clipId = (this.hostActor.player.currentClipId ?? 'idle') as HybridClipId;
        const eqMode = this.hostActor.player instanceof EquipmentRigPlayer
          ? this.hostActor.player.selectedEquipment
          : 'one-hand';
        const sample = evaluateHybridPose(clipId, this.hostActor.player.time, eqMode, this.reducedMotion);
        drewCustom = drawHybridCharacterTo2D(ctx, this.hostActor.id, sample, hostX, groundY + 4, cssH * 0.40, false);
      }
      if (!drewCustom) {
        const actorScale = this.hostActor.id === 'warrior' ? (cssH / 720) * 0.62 : hostScale;
        const actorGround = this.hostActor.id === 'warrior' ? groundY + 6 : groundY;
        drawBundleTo2D(ctx, this.hostActor.bundle, this.hostActor.player, hostX, actorGround, actorScale, false);
      }
    }

    if (this.enemyActor) {
      drawBundleTo2D(ctx, this.enemyActor.bundle, this.enemyActor.player, enemyX, groundY, goblinScale, true);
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
