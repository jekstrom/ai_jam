/**
 * Browser WebAudio mixer wrapping AudioMixerModel with MediaStream tap for trailer capture.
 */
import type { z } from 'zod';
import type { AssetManifest, AssetManifestEntry } from '../content/schemas.ts';
import type { KeyValueStore } from '../engine/save.ts';
import {
  AudioMixerModel,
  MusicPlayOptionsSchema,
  OneShotOptionsSchema,
  clampGain,
  type AudioMixerSnapshot,
} from '../systems/audioMixer.ts';

interface MusicChannel {
  id: string;
  source: AudioBufferSourceNode;
  gain: GainNode;
}

/**
 * Browser WebAudio mixer with MediaStream tap for trailer capture.
 * Safely degrades to a no-op when WebAudio is unavailable (headless / SSR).
 */
export class AudioMixer {
  readonly model: AudioMixerModel;
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private uiGain: GainNode | null = null;
  private mediaDest: MediaStreamAudioDestinationNode | null = null;
  private readonly buffers = new Map<string, AudioBuffer>();
  private currentMusic: MusicChannel | null = null;
  private readonly maxOneShots: number;
  private activeOneShots = 0;

  constructor(options?: { storage?: KeyValueStore | null; key?: string; maxOneShots?: number }) {
    this.model = new AudioMixerModel({ storage: options?.storage, key: options?.key });
    this.maxOneShots = Math.max(4, options?.maxOneShots ?? 24);
    this.model.subscribe(() => this.syncGains());
  }

  static supported(): boolean {
    return typeof window !== 'undefined' && typeof (window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext) === 'function';
  }

  /**
   * Lazily initializes AudioContext, gain bus graph, and MediaStream tap.
   * Safe to call multiple times or before user gesture.
   */
  ensureContext(): AudioContext | null {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => undefined);
      }
      return this.ctx;
    }
    if (!AudioMixer.supported()) return null;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const master = ctx.createGain();
    const music = ctx.createGain();
    const sfx = ctx.createGain();
    const ui = ctx.createGain();

    music.connect(master);
    sfx.connect(master);
    ui.connect(master);
    master.connect(ctx.destination);

    if (typeof ctx.createMediaStreamDestination === 'function') {
      this.mediaDest = ctx.createMediaStreamDestination();
      master.connect(this.mediaDest);
    }

    this.ctx = ctx;
    this.masterGain = master;
    this.musicGain = music;
    this.sfxGain = sfx;
    this.uiGain = ui;
    this.syncGains();
    return ctx;
  }

  /**
   * Returns a MediaStream carrying the post-master game audio mix for trailer capture.
   */
  getMediaStream(): MediaStream | null {
    this.ensureContext();
    return this.mediaDest?.stream ?? null;
  }

  /**
   * Returns the MediaStream tap only when the AudioContext is actively running,
   * avoiding empty WebM captures in headless browsers where WebAudio is suspended.
   */
  getActiveMediaStream(): MediaStream | null {
    if (!this.ctx || this.ctx.state !== 'running') return null;
    return this.mediaDest?.stream ?? null;
  }

  syncGains(): void {
    if (!this.ctx || !this.masterGain || !this.musicGain || !this.sfxGain || !this.uiGain) return;
    const now = this.ctx.currentTime;
    const s = this.model.getSettings();
    this.masterGain.gain.setTargetAtTime(s.muted ? 0 : clampGain(s.master), now, 0.015);
    this.musicGain.gain.setTargetAtTime(clampGain(s.music * this.model.duckFactor), now, 0.02);
    this.sfxGain.gain.setTargetAtTime(clampGain(s.sfx), now, 0.015);
    this.uiGain.gain.setTargetAtTime(clampGain(s.ui), now, 0.015);
  }

  update(dt: number): void {
    const prev = this.model.duckFactor;
    const next = this.model.updateDuck(dt);
    if (next !== prev) this.syncGains();
  }

  loadFromManifest(manifest: AssetManifest): AssetManifestEntry[] {
    return this.model.indexManifest(manifest);
  }

  /** Returns a decoded sound only if the mixer has already loaded it. */
  getLoadedAsset(id: string): AudioBuffer | undefined {
    return this.buffers.get(id);
  }

  async preloadAsset(id: string, fetchImpl: typeof fetch = globalThis.fetch): Promise<AudioBuffer | null> {
    const cached = this.buffers.get(id);
    if (cached) return cached;
    const entry = this.model.getManifestEntry(id);
    if (!entry) return null;
    const ctx = this.ensureContext();
    if (!ctx) return null;
    const url = entry.path.startsWith('http') || entry.path.startsWith('/') || entry.path.startsWith('./')
      ? entry.path
      : `./${entry.path}`;
    const resp = await fetchImpl(url);
    if (!resp.ok) throw new Error(`Failed to fetch audio asset "${id}" (${resp.status})`);
    const arrayBuf = await resp.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arrayBuf);
    this.buffers.set(id, decoded);
    return decoded;
  }

  /**
   * Plays a decoded one-shot buffer with pitch & volume variation and optional music ducking.
   */
  playOneShot(id: string, options?: z.input<typeof OneShotOptionsSchema>, rand: () => number = Math.random): boolean {
    const cfg = OneShotOptionsSchema.parse(options ?? {});
    const buf = this.buffers.get(id);
    if (!buf) return false;
    const ctx = this.ensureContext();
    if (!ctx || this.activeOneShots >= this.maxOneShots) return false;

    const busNode = cfg.bus === 'ui' ? this.uiGain : this.sfxGain;
    if (!busNode) return false;

    const source = ctx.createBufferSource();
    source.buffer = buf;
    const low = Math.min(cfg.pitchMin, cfg.pitchMax);
    const high = Math.max(cfg.pitchMin, cfg.pitchMax);
    source.playbackRate.value = low + (high - low) * rand();

    const gain = ctx.createGain();
    gain.gain.value = Math.min(2, Math.max(0, cfg.volume));
    source.connect(gain);
    gain.connect(busNode);

    this.activeOneShots += 1;
    source.onended = () => {
      this.activeOneShots = Math.max(0, this.activeOneShots - 1);
      source.disconnect();
      gain.disconnect();
    };

    if (cfg.duckMusic) {
      this.model.triggerDuck(cfg.duckGain, cfg.duckHoldSeconds);
      this.syncGains();
    }

    source.start();
    return true;
  }

  /**
   * Crossfades from the active music track to a newly decoded buffer.
   */
  playMusic(id: string, options?: z.input<typeof MusicPlayOptionsSchema>): boolean {
    const cfg = MusicPlayOptionsSchema.parse(options ?? {});
    const buf = this.buffers.get(id);
    if (!buf) return false;
    const ctx = this.ensureContext();
    if (!ctx || !this.musicGain) return false;

    const now = ctx.currentTime;
    const fade = cfg.fadeSeconds;

    if (this.currentMusic) {
      const old = this.currentMusic;
      old.gain.gain.cancelScheduledValues(now);
      old.gain.gain.setValueAtTime(old.gain.gain.value, now);
      old.gain.gain.linearRampToValueAtTime(0.0001, now + fade);
      try { old.source.stop(now + fade + 0.05); } catch { /* already stopped */ }
    }

    const source = ctx.createBufferSource();
    source.buffer = buf;
    source.loop = cfg.loop;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(fade > 0 ? 0.0001 : cfg.volume, now);
    if (fade > 0) gain.gain.linearRampToValueAtTime(Math.max(0.0001, cfg.volume), now + fade);

    source.connect(gain);
    gain.connect(this.musicGain);
    source.start(now);

    this.currentMusic = { id, source, gain };
    this.model.setActiveMusicId(id);
    return true;
  }

  stopMusic(fadeSeconds = 0.35): void {
    if (!this.currentMusic || !this.ctx) {
      this.model.setActiveMusicId(null);
      return;
    }
    const now = this.ctx.currentTime;
    const old = this.currentMusic;
    this.currentMusic = null;
    this.model.setActiveMusicId(null);
    old.gain.gain.cancelScheduledValues(now);
    old.gain.gain.setValueAtTime(old.gain.gain.value, now);
    old.gain.gain.linearRampToValueAtTime(0.0001, now + Math.max(0, fadeSeconds));
    try { old.source.stop(now + Math.max(0, fadeSeconds) + 0.05); } catch { /* already stopped */ }
  }

  /**
   * Procedural tone helper for neutral UI feedback and audio tap testing without external files.
   */
  playTone(opts: {
    bus?: 'sfx' | 'ui' | 'music';
    frequency?: number;
    duration?: number;
    type?: OscillatorType;
    volume?: number;
    duckMusic?: boolean;
  } = {}): boolean {
    const ctx = this.ensureContext();
    if (!ctx) return false;
    const bus = opts.bus ?? 'ui';
    const target = bus === 'music' ? this.musicGain : bus === 'sfx' ? this.sfxGain : this.uiGain;
    if (!target) return false;

    const now = ctx.currentTime;
    const dur = Math.min(2, Math.max(0.02, opts.duration ?? 0.09));
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = opts.type ?? 'triangle';
    osc.frequency.setValueAtTime(Math.min(4000, Math.max(60, opts.frequency ?? 440)), now);

    const vol = Math.min(1, Math.max(0.001, opts.volume ?? 0.25));
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    osc.connect(gain);
    gain.connect(target);

    if (opts.duckMusic) {
      this.model.triggerDuck(0.35, dur + 0.15);
      this.syncGains();
    }

    osc.start(now);
    osc.stop(now + dur + 0.01);
    return true;
  }

  snapshot(): AudioMixerSnapshot {
    return this.model.snapshot(this.buffers.size, this.mediaDest !== null);
  }

  dispose(): void {
    this.stopMusic(0);
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close().catch(() => undefined);
    }
    this.ctx = null;
    this.masterGain = null;
    this.musicGain = null;
    this.sfxGain = null;
    this.uiGain = null;
    this.mediaDest = null;
  }
}
