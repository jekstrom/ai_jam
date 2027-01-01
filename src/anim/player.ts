/**
 * High-level zero-GC animation player for a compiled 2D skeletal rig.
 *
 * Supports clip playback, crossfade blending between two clips, runtime skin
 * and part swaps (refusing locked sockets like sword_r), socket world queries,
 * and audio cue dispatch to runtime.audio.playCue.
 *
 * DOM-free.
 */
import { SfxCueIdSchema, type SfxCueId } from '../systems/sfxCatalog.ts';
import {
  FLOATS_PER_SOCKET,
  blendLocalPoses,
  collectCrossedEvents,
  createPoseState,
  normalizeClipTime,
  radToDeg,
  resetPhysicsState,
  sampleClipInto,
  sampleDrawOrderInto,
  sampleSlotAttachmentsInto,
  solveWorldTransforms,
  type CompiledClip,
  type CompiledClipEvent,
  type CompiledRig,
  type RigPoseState,
} from './solver.ts';

export interface AudioCueSink {
  playCue(cue: SfxCueId, options?: { volume?: number }): boolean;
}

export interface SocketTransformOut {
  x: number;
  y: number;
  rotationDeg: number;
  worldOverride: boolean;
}

export type ClipEventHandler = (event: CompiledClipEvent) => void;

const KNOWN_SFX_CUES = new Set<string>(SfxCueIdSchema.options);

export class RigPlayer {
  readonly rig: CompiledRig;
  readonly pose: RigPoseState;
  private readonly clips = new Map<string, CompiledClip>();

  private currentClip: CompiledClip | null = null;
  private currentTime = 0;
  private currentStarted = false;

  private prevClip: CompiledClip | null = null;
  private prevTime = 0;
  private blendElapsed = 0;
  private blendDuration = 0;

  private speed = 1;
  private hitstopRemaining = 0;
  private activeSkin: string | null = null;
  private audioSink: AudioCueSink | null = null;
  private readonly audioOpts: { volume?: number } = { volume: 1 };

  constructor(rig: CompiledRig, clips?: ReadonlyArray<CompiledClip>) {
    this.rig = rig;
    this.pose = createPoseState(rig);
    if (clips) {
      for (const c of clips) this.addClip(c);
    }
    this.resetToRestPose();
  }

  addClip(clip: CompiledClip): void {
    this.clips.set(clip.id, clip);
  }

  getClip(id: string): CompiledClip | undefined {
    return this.clips.get(id);
  }

  listClipIds(): string[] {
    return Array.from(this.clips.keys());
  }

  setAudioSink(sink: AudioCueSink | null): void {
    this.audioSink = sink;
  }

  setSpeed(speed: number): void {
    this.speed = Number.isFinite(speed) ? Math.max(0, speed) : 1;
  }

  get currentClipId(): string | null {
    return this.currentClip?.id ?? null;
  }

  get time(): number {
    return this.currentTime;
  }

  get isBlending(): boolean {
    return this.prevClip !== null && this.blendDuration > 0 && this.blendElapsed < this.blendDuration;
  }

  get blendWeight(): number {
    if (!this.isBlending) return 1;
    const w = this.blendElapsed / this.blendDuration;
    return w <= 0 ? 0 : w >= 1 ? 1 : w;
  }

  get skinName(): string | null {
    return this.activeSkin;
  }

  /** Trigger impact freeze frames (hitstop) that pause clip progression for tactile impact weight. */
  triggerHitstop(seconds: number): void {
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    this.hitstopRemaining = Math.max(this.hitstopRemaining, Math.min(0.5, seconds));
  }

  get hitstopTimeRemaining(): number {
    return this.hitstopRemaining;
  }

  get isInHitstop(): boolean {
    return this.hitstopRemaining > 0;
  }

  resetToRestPose(): void {
    resetPhysicsState(this.pose);
    for (let b = 0; b < this.rig.boneCount; b++) {
      this.pose.localX[b] = this.rig.restX[b];
      this.pose.localY[b] = this.rig.restY[b];
      this.pose.localRotRad[b] = this.rig.restRotRad[b];
      this.pose.localScaleX[b] = this.rig.restScaleX[b];
      this.pose.localScaleY[b] = this.rig.restScaleY[b];
    }
    solveWorldTransforms(this.rig, this.pose);
  }

  /**
   * Play a registered clip by id, optionally crossfading from the current clip.
   */
  play(clipId: string, crossfadeSeconds = 0): boolean {
    const next = this.clips.get(clipId);
    if (!next) return false;
    this.hitstopRemaining = 0;
    if (crossfadeSeconds > 0 && this.currentClip !== null) {
      this.prevClip = this.currentClip;
      this.prevTime = this.currentTime;
      this.blendDuration = crossfadeSeconds;
      this.blendElapsed = 0;
    } else {
      this.prevClip = null;
      this.blendDuration = 0;
      this.blendElapsed = 0;
      resetPhysicsState(this.pose);
    }
    this.currentClip = next;
    this.currentTime = 0;
    this.currentStarted = false;
    this.evaluatePose(0);
    return true;
  }

  /** Jump directly to an absolute time in the active clip without firing events. */
  seek(timeSeconds: number): void {
    if (!this.currentClip) return;
    this.hitstopRemaining = 0;
    const clip = this.currentClip;
    const targetT = normalizeClipTime(timeSeconds, clip.duration, clip.loop);
    this.currentStarted = true;
    this.prevClip = null;
    this.blendDuration = 0;

    // Deterministically warm spring-damper physics along the clip leading into targetT
    // so scrubbed frames and tests reproduce exact secondary cloak/hair trailing motion.
    if (this.rig.physicsCount > 0) {
      resetPhysicsState(this.pose);
      const warmupSteps = 18;
      const stepDt = 1 / 60;
      const startT = targetT - warmupSteps * stepDt;
      this.pose.physTime = Math.max(0, startT);
      for (let step = 0; step <= warmupSteps; step++) {
        const rawT = startT + step * stepDt;
        const sampleT = clip.loop
          ? normalizeClipTime(rawT, clip.duration, true)
          : Math.max(0, Math.min(clip.duration, rawT));
        this.currentTime = sampleT;
        this.evaluatePose(step === 0 ? 0 : stepDt);
      }
      this.currentTime = targetT;
      return;
    }

    this.currentTime = targetT;
    this.evaluatePose(0);
  }

  /** Apply a named skin from the rig (swaps kit slots, leaves unlisted slots intact). */
  setSkin(skinName: string | null): boolean {
    if (skinName === null) {
      this.pose.baseSlotAttachments.set(this.rig.defaultSlotAttachment);
      this.pose.slotAttachments.set(this.rig.defaultSlotAttachment);
      this.activeSkin = null;
      return true;
    }
    const skin = this.rig.skins.get(skinName);
    if (!skin) return false;
    for (let s = 0; s < this.rig.slotCount; s++) {
      const val = skin[s];
      if (val !== -2) {
        this.pose.baseSlotAttachments[s] = val;
        this.pose.slotAttachments[s] = val;
      }
    }
    this.activeSkin = skinName;
    return true;
  }

  /** Swap a single slot's attachment at runtime (null hides the slot). */
  setSlotAttachment(slotName: string, attachmentName: string | null): boolean {
    const sIdx = this.rig.slotNameToIndex.get(slotName);
    if (sIdx === undefined) return false;
    if (attachmentName === null) {
      this.pose.baseSlotAttachments[sIdx] = -1;
      this.pose.slotAttachments[sIdx] = -1;
      return true;
    }
    const attIdx = this.rig.slotAttachmentMaps[sIdx].get(attachmentName);
    if (attIdx === undefined) return false;
    this.pose.baseSlotAttachments[sIdx] = attIdx;
    this.pose.slotAttachments[sIdx] = attIdx;
    return true;
  }

  /** Query whether a socket is locked (e.g. sword_r). */
  isSocketLocked(socketName: string): boolean {
    const idx = this.rig.socketNameToIndex.get(socketName);
    return idx !== undefined && this.rig.socketLocked[idx] === 1;
  }

  /** Read a socket's solved world transform into a caller-owned struct (zero-GC). */
  getSocketWorldTransform(socketName: string, out: SocketTransformOut): boolean {
    const idx = this.rig.socketNameToIndex.get(socketName);
    if (idx === undefined) return false;
    const off = idx * FLOATS_PER_SOCKET;
    out.x = this.pose.socketWorld[off];
    out.y = this.pose.socketWorld[off + 1];
    out.rotationDeg = radToDeg(this.pose.socketWorld[off + 2]);
    out.worldOverride = this.pose.socketWorld[off + 3] === 1;
    return true;
  }

  /**
   * Advance the active clip by dt seconds, solve world transforms zero-GC,
   * and dispatch crossed events to onEvent and the attached AudioCueSink.
   */
  update(dt: number, onEvent?: ClipEventHandler): void {
    const clip = this.currentClip;
    if (!clip) return;
    const rawDt = dt > 0 && Number.isFinite(dt) ? dt : 0;
    if (this.hitstopRemaining > 0) {
      this.hitstopRemaining = Math.max(0, this.hitstopRemaining - rawDt);
      return;
    }
    const step = rawDt * this.speed;

    const prevT = this.currentTime;
    const includeStartZero = !this.currentStarted;
    let nextT = prevT + step;
    let wrapped = false;

    if (clip.loop) {
      if (nextT >= clip.duration) {
        nextT = normalizeClipTime(nextT, clip.duration, true);
        wrapped = step > 0;
      }
    } else if (nextT > clip.duration) {
      nextT = clip.duration;
    }

    this.currentTime = nextT;
    this.currentStarted = true;

    if (this.prevClip !== null) {
      this.prevTime = normalizeClipTime(this.prevTime + step, this.prevClip.duration, this.prevClip.loop);
      this.blendElapsed += step;
      if (this.blendElapsed >= this.blendDuration) {
        this.prevClip = null;
        this.blendDuration = 0;
      }
    }

    this.evaluatePose(step);

    const fired = collectCrossedEvents(clip, prevT, nextT, wrapped, includeStartZero, this.pose);
    for (let i = 0; i < fired; i++) {
      const ev = clip.events[this.pose.firedEvents[i]];
      if (ev.hitstop && ev.hitstop > 0) {
        this.triggerHitstop(ev.hitstop);
      }
      if (onEvent) onEvent(ev);
      if (this.audioSink && ev.cueId && KNOWN_SFX_CUES.has(ev.cueId)) {
        if (ev.volume !== undefined) { this.audioOpts.volume = ev.volume; this.audioSink.playCue(ev.cueId as SfxCueId, this.audioOpts); } else { this.audioSink.playCue(ev.cueId as SfxCueId); }
      }
    }
  }

  protected evaluatePose(dt = 0): void {
    const clip = this.currentClip;
    if (!clip) return;

    if (this.prevClip !== null && this.blendDuration > 0 && this.blendElapsed < this.blendDuration) {
      sampleClipInto(
        this.rig,
        this.prevClip,
        this.prevTime,
        this.pose.localX,
        this.pose.localY,
        this.pose.localRotRad,
        this.pose.localScaleX,
        this.pose.localScaleY,
      );
      sampleClipInto(
        this.rig,
        clip,
        this.currentTime,
        this.pose.blendX,
        this.pose.blendY,
        this.pose.blendRotRad,
        this.pose.blendScaleX,
        this.pose.blendScaleY,
      );
      blendLocalPoses(this.pose, this.rig.boneCount, this.blendElapsed / this.blendDuration);
    } else {
      sampleClipInto(
        this.rig,
        clip,
        this.currentTime,
        this.pose.localX,
        this.pose.localY,
        this.pose.localRotRad,
        this.pose.localScaleX,
        this.pose.localScaleY,
      );
    }

    sampleDrawOrderInto(this.rig, clip, this.currentTime, this.pose);
    sampleSlotAttachmentsInto(this.rig, clip, this.currentTime, this.pose);
    solveWorldTransforms(this.rig, this.pose, clip, this.currentTime, true, dt);
  }
}
