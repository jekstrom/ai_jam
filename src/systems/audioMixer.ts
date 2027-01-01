/**
 * WebAudio mixer with typed buses (master, music, sfx, ui), ducking,
 * hitstop silence cuts, crossfading music, one-shot pool with pitch/volume
 * variation, AssetManifest loading, settings persistence, and a MediaStream
 * tap for the dev trailer recorder (src/dev/capture.ts).
 *
 * AudioMixerModel is completely DOM-free and holds all gain math, clamping,
 * ducking, hitstop silence, and manifest index state. AudioMixer wraps WebAudio
 * when available.
 */
import { z } from 'zod';
import { AssetManifestSchema, type AssetManifest, type AssetManifestEntry } from '../content/schemas.ts';
import { SaveSlot, type KeyValueStore } from '../engine/save.ts';

export const AudioBusNameSchema = z.enum(['master', 'music', 'sfx', 'ui']);
export type AudioBusName = z.infer<typeof AudioBusNameSchema>;

export const ALL_AUDIO_BUSES: readonly AudioBusName[] = AudioBusNameSchema.options;

export const AudioSettingsSchema = z.strictObject({
  master: z.number().min(0).max(1).finite().default(0.8),
  music: z.number().min(0).max(1).finite().default(0.6),
  sfx: z.number().min(0).max(1).finite().default(0.85),
  ui: z.number().min(0).max(1).finite().default(0.75),
  muted: z.boolean().default(false),
});

export type AudioSettings = z.infer<typeof AudioSettingsSchema>;

export const OneShotOptionsSchema = z.strictObject({
  bus: z.enum(['sfx', 'ui']).default('sfx'),
  volume: z.number().min(0).max(2).finite().default(1),
  pitchMin: z.number().min(0.25).max(4).finite().default(1),
  pitchMax: z.number().min(0.25).max(4).finite().default(1),
  duckMusic: z.boolean().default(false),
  duckGain: z.number().min(0.05).max(1).finite().default(0.35),
  duckHoldSeconds: z.number().min(0).max(10).finite().default(0.25),
});

export type OneShotOptions = z.infer<typeof OneShotOptionsSchema>;

export const MusicPlayOptionsSchema = z.strictObject({
  fadeSeconds: z.number().min(0).max(10).finite().default(0.75),
  loop: z.boolean().default(true),
  volume: z.number().min(0).max(1).finite().default(1),
});

export type MusicPlayOptions = z.infer<typeof MusicPlayOptionsSchema>;

export const AudioMixerSnapshotSchema = z.strictObject({
  settings: AudioSettingsSchema,
  effectiveGains: z.strictObject({
    master: z.number().min(0).max(1),
    music: z.number().min(0).max(1),
    sfx: z.number().min(0).max(1),
    ui: z.number().min(0).max(1),
  }),
  duckFactor: z.number().min(0).max(1),
  activeMusicId: z.string().nullable(),
  manifestAudioCount: z.number().int().min(0),
  loadedBufferCount: z.number().int().min(0),
  mediaStreamReady: z.boolean(),
});

export type AudioMixerSnapshot = z.infer<typeof AudioMixerSnapshotSchema>;

export function clampGain(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function defaultAudioSettings(): AudioSettings {
  return {
    master: 0.8,
    music: 0.6,
    sfx: 0.85,
    ui: 0.75,
    muted: false,
  };
}

/**
 * Pure, DOM-free mixer model for gain math, clamping, ducking, hitstop silence,
 * settings persistence, and audio manifest lookup.
 */
export class AudioMixerModel {
  private settings: AudioSettings;
  private readonly saveSlot: SaveSlot<AudioSettings>;
  private duckGain = 1;
  private duckTarget = 1;
  private duckHoldLeft = 0;
  private hitstopLeft = 0;
  private activeMusicId: string | null = null;
  private readonly manifestAudio = new Map<string, AssetManifestEntry>();
  private readonly listeners = new Set<(settings: AudioSettings) => void>();

  constructor(options?: { storage?: KeyValueStore | null; key?: string }) {
    this.saveSlot = new SaveSlot<AudioSettings>({
      key: options?.key ?? 'starter_audio_v1',
      version: 1,
      defaults: defaultAudioSettings,
      storage: options?.storage,
    });
    const loaded = this.saveSlot.load();
    const parsed = loaded ? AudioSettingsSchema.safeParse(loaded) : null;
    this.settings = parsed && parsed.success ? parsed.data : defaultAudioSettings();
  }

  getSettings(): AudioSettings {
    return { ...this.settings };
  }

  setVolume(bus: AudioBusName, volume: number): AudioSettings {
    AudioBusNameSchema.parse(bus);
    const clamped = clampGain(volume);
    this.settings = { ...this.settings, [bus]: clamped };
    this.saveSlot.save(this.settings);
    this.emit();
    return this.getSettings();
  }

  setMuted(muted: boolean): AudioSettings {
    this.settings = { ...this.settings, muted: Boolean(muted) };
    this.saveSlot.save(this.settings);
    this.emit();
    return this.getSettings();
  }

  resetSettings(): AudioSettings {
    this.settings = defaultAudioSettings();
    this.saveSlot.save(this.settings);
    this.emit();
    return this.getSettings();
  }

  effectiveGain(bus: AudioBusName): number {
    if (this.settings.muted || this.hitstopLeft > 0) return 0;
    const master = clampGain(this.settings.master);
    if (bus === 'master') return master;
    const busVol = clampGain(this.settings[bus]);
    if (bus === 'music') return clampGain(master * busVol * clampGain(this.duckGain));
    return clampGain(master * busVol);
  }

  triggerDuck(targetGain = 0.35, holdSeconds = 0.25): void {
    this.duckTarget = clampGain(targetGain);
    this.duckGain = Math.min(this.duckGain, this.duckTarget);
    this.duckHoldLeft = Math.max(this.duckHoldLeft, Math.max(0, holdSeconds));
  }

  /**
   * Cuts all mixer output to dead silence for durationSeconds (for example,
   * the 120ms hitstop before the monolith slam).
   */
  triggerHitstop(durationSeconds = 0.12): void {
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return;
    this.hitstopLeft = Math.max(this.hitstopLeft, Math.min(5, durationSeconds));
  }

  updateHitstop(dt: number): number {
    if (!Number.isFinite(dt) || dt <= 0) return this.hitstopFactor;
    if (this.hitstopLeft > 0) {
      this.hitstopLeft = Math.max(0, this.hitstopLeft - dt);
    }
    return this.hitstopFactor;
  }

  get hitstopFactor(): number {
    return this.hitstopLeft > 0 ? 0 : 1;
  }

  get hitstopRemainingSeconds(): number {
    return this.hitstopLeft;
  }

  updateDuck(dt: number): number {
    if (!Number.isFinite(dt) || dt <= 0) return this.duckGain;
    if (this.duckHoldLeft > 0) {
      this.duckHoldLeft = Math.max(0, this.duckHoldLeft - dt);
    } else if (this.duckGain < 1) {
      this.duckGain = clampGain(this.duckGain + dt * 2.5);
      if (this.duckGain >= 0.999) {
        this.duckGain = 1;
        this.duckTarget = 1;
      }
    }
    return this.duckGain;
  }

  get duckFactor(): number {
    return clampGain(this.duckGain);
  }

  setActiveMusicId(id: string | null): void {
    this.activeMusicId = id;
  }

  get musicId(): string | null {
    return this.activeMusicId;
  }

  indexManifest(manifest: AssetManifest): AssetManifestEntry[] {
    const parsed = AssetManifestSchema.parse(manifest);
    this.manifestAudio.clear();
    const audioEntries: AssetManifestEntry[] = [];
    for (const entry of parsed.assets) {
      if (entry.kind === 'audio') {
        this.manifestAudio.set(entry.id, entry);
        audioEntries.push(entry);
      }
    }
    return audioEntries;
  }

  getManifestEntry(id: string): AssetManifestEntry | undefined {
    return this.manifestAudio.get(id);
  }

  listManifestAudio(): AssetManifestEntry[] {
    return [...this.manifestAudio.values()];
  }

  subscribe(listener: (settings: AudioSettings) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  snapshot(loadedBufferCount = 0, mediaStreamReady = false): AudioMixerSnapshot {
    return {
      settings: this.getSettings(),
      effectiveGains: {
        master: this.effectiveGain('master'),
        music: this.effectiveGain('music'),
        sfx: this.effectiveGain('sfx'),
        ui: this.effectiveGain('ui'),
      },
      duckFactor: this.duckFactor,
      activeMusicId: this.activeMusicId,
      manifestAudioCount: this.manifestAudio.size,
      loadedBufferCount,
      mediaStreamReady,
    };
  }

  private emit(): void {
    const copy = this.getSettings();
    for (const l of this.listeners) l(copy);
  }
}
