/**
 * Browser WebAudio mixer wrapping AudioMixerModel with MediaStream tap for trailer capture,
 * Oath SFX cue playback with variation & pitch jitter, hitstop silence cuts,
 * named looping beds, and pooled/granular dice-at-scale audio.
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
import {
  DEFAULT_DICE_AUDIO_CONFIG,
  DiceAudioConfigSchema,
  DiceVoicePool,
  computeDamageTickPitch,
  computeDiceLayerMix,
  type DamageTickPitchOptions,
  type DiceAudioConfig,
  type DiceCountInput,
  type DiceLayerMix,
} from '../systems/diceAudio.ts';
import {
  ALL_OATH_SFX_ASSET_IDS,
  OATH_SFX_CATALOG,
  pickVariationId,
  type SfxCueId,
} from '../systems/sfxCatalog.ts';

interface MusicChannel {
  id: string;
  source: AudioBufferSourceNode;
  gain: GainNode;
}

interface LoopChannel {
  id: string;
  source: AudioBufferSourceNode;
  gain: GainNode;
  bus: 'sfx' | 'music';
}

/**
 * Browser WebAudio mixer with MediaStream tap for trailer capture.
 * Safely degrades to a no-op when WebAudio is unavailable (headless / SSR).
 */
export class AudioMixer {
  readonly model: AudioMixerModel;
  readonly diceVoices: DiceVoicePool;
  private diceConfig: DiceAudioConfig = { ...DEFAULT_DICE_AUDIO_CONFIG };
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private uiGain: GainNode | null = null;
  private mediaDest: MediaStreamAudioDestinationNode | null = null;
  private readonly buffers = new Map<string, AudioBuffer>();
  private readonly activeLoops = new Map<string, LoopChannel>();
  private readonly lastCueVariant = new Map<SfxCueId, string>();
  private currentMusic: MusicChannel | null = null;
  private readonly maxOneShots: number;
  private activeOneShots = 0;

  constructor(options?: {
    storage?: KeyValueStore | null;
    key?: string;
    maxOneShots?: number;
    diceConfig?: Partial<DiceAudioConfig>;
  }) {
    this.model = new AudioMixerModel({ storage: options?.storage, key: options?.key });
    this.maxOneShots = Math.max(4, options?.maxOneShots ?? 24);
    if (options?.diceConfig) {
      this.diceConfig = DiceAudioConfigSchema.parse({ ...DEFAULT_DICE_AUDIO_CONFIG, ...options.diceConfig });
    }
    this.diceVoices = new DiceVoicePool(this.diceConfig);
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
    // Headless Chrome can report "running" while the audio clock stays at baseLatency.
    // A clock that has not moved past that point makes MediaRecorder write an empty WebM.
    const floor = this.ctx.baseLatency || 0;
    if (this.ctx.currentTime <= floor + 1e-6) return null;
    return this.mediaDest?.stream ?? null;
  }

  syncGains(): void {
    if (!this.ctx || !this.masterGain || !this.musicGain || !this.sfxGain || !this.uiGain) return;
    const now = this.ctx.currentTime;
    const s = this.model.getSettings();
    const hitstop = this.model.hitstopFactor;
    const masterTarget = s.muted || hitstop === 0 ? 0 : clampGain(s.master);
    const masterTau = hitstop === 0 ? 0.004 : 0.015;
    this.masterGain.gain.setTargetAtTime(masterTarget, now, masterTau);
    this.musicGain.gain.setTargetAtTime(clampGain(s.music * this.model.duckFactor), now, 0.02);
    this.sfxGain.gain.setTargetAtTime(clampGain(s.sfx), now, 0.015);
    this.uiGain.gain.setTargetAtTime(clampGain(s.ui), now, 0.015);
  }

  update(dt: number): void {
    const prevDuck = this.model.duckFactor;
    const prevHitstop = this.model.hitstopFactor;
    const nextDuck = this.model.updateDuck(dt);
    const nextHitstop = this.model.updateHitstop(dt);
    if (nextDuck !== prevDuck || nextHitstop !== prevHitstop) {
      this.syncGains();
    }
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
   * Preloads every promoted asset in Oath's SFX catalog that exists in the loaded manifest.
   */
  async preloadSfxCatalog(fetchImpl: typeof fetch = globalThis.fetch): Promise<string[]> {
    const loaded: string[] = [];
    await Promise.all(
      ALL_OATH_SFX_ASSET_IDS.map(async (id) => {
        const buf = await this.preloadAsset(id, fetchImpl);
        if (buf) loaded.push(id);
      }),
    );
    return loaded;
  }

  /**
   * Plays a decoded one-shot buffer with pitch & volume variation and optional music ducking.
   */
  playOneShot(
    id: string,
    options?: z.input<typeof OneShotOptionsSchema>,
    rand: () => number = Math.random,
    onEnded?: () => void,
  ): boolean {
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
      onEnded?.();
    };

    if (cfg.duckMusic) {
      this.model.triggerDuck(cfg.duckGain, cfg.duckHoldSeconds);
      this.syncGains();
    }

    source.start();
    return true;
  }

  /**
   * Plays a logical Oath SFX cue, picking a non-repeating variation with light pitch jitter.
   */
  playCue(
    cue: SfxCueId,
    overrides?: Partial<z.input<typeof OneShotOptionsSchema>>,
    rand: () => number = Math.random,
  ): boolean {
    const def = OATH_SFX_CATALOG[cue];
    const assetId = pickVariationId(cue, rand, this.lastCueVariant.get(cue));
    this.lastCueVariant.set(cue, assetId);
    return this.playOneShot(
      assetId,
      {
        bus: overrides?.bus ?? def.bus,
        volume: overrides?.volume ?? def.volume,
        pitchMin: overrides?.pitchMin ?? def.pitchMin,
        pitchMax: overrides?.pitchMax ?? def.pitchMax,
        duckMusic: overrides?.duckMusic ?? false,
        duckGain: overrides?.duckGain ?? 0.35,
        duckHoldSeconds: overrides?.duckHoldSeconds ?? 0.25,
      },
      rand,
    );
  }

  /**
   * Plays the damage-counter odometer tick pitched upward with chainIndex.
   */
  playDamageTick(
    chainIndex: number,
    options?: Partial<DamageTickPitchOptions> & { volume?: number },
    rand: () => number = Math.random,
  ): boolean {
    const { volume, ...pitchOptions } = options ?? {};
    const pitch = computeDamageTickPitch(chainIndex, pitchOptions);
    return this.playCue(
      'damage_tick',
      {
        pitchMin: pitch,
        pitchMax: pitch,
        volume: volume ?? OATH_SFX_CATALOG.damage_tick.volume,
      },
      rand,
    );
  }

  /**
   * Drops the master mix to dead silence for durationSeconds (default 120ms) for hitstop payoff.
   */
  triggerHitstopSilence(durationSeconds = 0.12): void {
    this.model.triggerHitstop(durationSeconds);
    this.syncGains();
  }

  /**
   * Starts or updates a named looping sound on the sfx or music bus.
   */
  startLoop(
    id: string,
    options?: { bus?: 'sfx' | 'music'; volume?: number; fadeSeconds?: number },
  ): boolean {
    const bus = options?.bus ?? 'sfx';
    const targetVol = clampGain(options?.volume ?? 0.8);
    const fade = Math.max(0, options?.fadeSeconds ?? 0.12);

    const existing = this.activeLoops.get(id);
    if (existing) {
      this.setLoopVolume(id, targetVol, fade);
      return true;
    }

    const buf = this.buffers.get(id);
    if (!buf) return false;
    const ctx = this.ensureContext();
    if (!ctx) return false;
    const busNode = bus === 'music' ? this.musicGain : this.sfxGain;
    if (!busNode) return false;

    const now = ctx.currentTime;
    const source = ctx.createBufferSource();
    source.buffer = buf;
    source.loop = true;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(fade > 0 ? 0.0001 : targetVol, now);
    if (fade > 0) {
      gain.gain.linearRampToValueAtTime(Math.max(0.0001, targetVol), now + fade);
    }

    source.connect(gain);
    gain.connect(busNode);
    source.start(now);

    this.activeLoops.set(id, { id, source, gain, bus });
    return true;
  }

  setLoopVolume(id: string, volume: number, fadeSeconds = 0.1): boolean {
    const loop = this.activeLoops.get(id);
    if (!loop || !this.ctx) return false;
    const now = this.ctx.currentTime;
    const target = Math.max(0.0001, clampGain(volume));
    loop.gain.gain.cancelScheduledValues(now);
    loop.gain.gain.setValueAtTime(Math.max(0.0001, loop.gain.gain.value), now);
    loop.gain.gain.linearRampToValueAtTime(target, now + Math.max(0.005, fadeSeconds));
    return true;
  }

  stopLoop(id: string, fadeSeconds = 0.15): void {
    const loop = this.activeLoops.get(id);
    if (!loop) return;
    this.activeLoops.delete(id);
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const fade = Math.max(0, fadeSeconds);
    loop.gain.gain.cancelScheduledValues(now);
    loop.gain.gain.setValueAtTime(Math.max(0.0001, loop.gain.gain.value), now);
    loop.gain.gain.linearRampToValueAtTime(0.0001, now + fade);
    try {
      loop.source.stop(now + fade + 0.05);
    } catch {
      /* already stopped */
    }
  }

  getDiceAudioConfig(): DiceAudioConfig {
    return { ...this.diceConfig };
  }

  setDiceAudioConfig(patch: Partial<DiceAudioConfig>): DiceAudioConfig {
    this.diceConfig = DiceAudioConfigSchema.parse({ ...this.diceConfig, ...patch });
    this.diceVoices.configure(this.diceConfig);
    return this.getDiceAudioConfig();
  }

  /**
   * Updates pooled/granular dice layers for any dice count (plain number or BigNum).
   * Crossfades rattle and sand beds and optionally triggers voice-capped clack bursts.
   */
  updateDiceAudio(
    diceCount: DiceCountInput,
    options?: { burst?: boolean; fadeSeconds?: number },
    rand: () => number = Math.random,
  ): DiceLayerMix {
    const mix = computeDiceLayerMix(diceCount, this.diceConfig);
    const fade = Math.max(0.02, options?.fadeSeconds ?? 0.12);

    this.diceVoices.setContinuousLayers(mix.activeContinuousLayers);

    if (mix.rattleGain > 0.001) {
      this.startLoop('sfx_dice_rattle_bed', { bus: 'sfx', volume: mix.rattleGain, fadeSeconds: fade });
    } else {
      this.stopLoop('sfx_dice_rattle_bed', fade);
    }

    if (mix.sandGain > 0.001) {
      this.startLoop('sfx_sand_avalanche', { bus: 'sfx', volume: mix.sandGain, fadeSeconds: fade });
    } else {
      this.stopLoop('sfx_sand_avalanche', fade);
    }

    if (options?.burst && mix.clackBurstCount > 0 && mix.clackGain > 0.001) {
      const granted = this.diceVoices.acquireClackBurst(mix.clackBurstCount);
      for (let i = 0; i < granted; i++) {
        const assetId = pickVariationId('dice_clack', rand, this.lastCueVariant.get('dice_clack'));
        this.lastCueVariant.set('dice_clack', assetId);
        const started = this.playOneShot(
          assetId,
          {
            bus: 'sfx',
            volume: mix.clackGain * OATH_SFX_CATALOG.dice_clack.volume,
            pitchMin: this.diceConfig.clackPitchMin,
            pitchMax: this.diceConfig.clackPitchMax,
          },
          rand,
          () => this.diceVoices.releaseClackVoice(),
        );
        if (!started) {
          this.diceVoices.releaseClackVoice();
        }
      }
    }

    return mix;
  }

  /** Fades out the continuous dice rattle and sand beds and resets continuous voice tracking. */
  stopDiceAudio(fadeSeconds = 0.2): void {
    this.stopLoop('sfx_dice_rattle_bed', fadeSeconds);
    this.stopLoop('sfx_sand_avalanche', fadeSeconds);
    this.diceVoices.setContinuousLayers(0);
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
    for (const id of [...this.activeLoops.keys()]) {
      this.stopLoop(id, 0);
    }
    this.diceVoices.reset();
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
