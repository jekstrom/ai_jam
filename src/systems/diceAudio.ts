/**
 * DOM-free dice-at-scale audio layer mapping, voice cap pool, and damage-tick pitch curve.
 *
 * Big dice pools (hundreds to billions and beyond) cannot play one sound per die.
 * This module maps any count (plain number or BigNum) to three crossfaded layers:
 *   1. Individual bone/stone clack bursts (small counts, strictly capped)
 *   2. Granular rattle bed loop (medium counts)
 *   3. Fluid sand avalanche roar loop (large counts, matching the renderer's sand handoff)
 *
 * Cost is O(1) for every count, including 1e100+.
 */
import { z } from 'zod';
import { clampGain } from './audioMixer.ts';

export interface BigNumCount {
  mantissa: number;
  exp10: number;
}

export type DiceCountInput = number | BigNumCount;

export const DiceAudioConfigSchema = z.strictObject({
  /** Counts at or below this play full clack bursts with no fade-down. */
  clackFullBelow: z.number().min(1).max(1000).finite().default(8),
  /** Count where individual clacks finish fading out. */
  clackFadeEnd: z.number().min(2).max(10000).finite().default(40),
  /** Count where the granular rattle bed begins fading in. */
  rattleFadeInStart: z.number().min(1).max(10000).finite().default(6),
  /** Count where the rattle bed reaches full level. */
  rattleFullStart: z.number().min(2).max(100000).finite().default(24),
  /** Count where the rattle bed begins crossfading into the sand roar. */
  rattleFadeOutStart: z.number().min(10).max(1e9).finite().default(400),
  /** Count where the rattle bed finishes fading out (matches hero-die cap ~2000). */
  rattleFadeOutEnd: z.number().min(20).max(1e9).finite().default(2500),
  /** Count where the fluid sand avalanche roar begins fading in. */
  sandFadeInStart: z.number().min(10).max(1e9).finite().default(300),
  /** Count where the sand avalanche roar reaches full level. */
  sandFullStart: z.number().min(20).max(1e9).finite().default(3000),
  /** Hard cap on clack one-shots triggered in a single burst, regardless of count. */
  maxClackVoicesPerBurst: z.number().int().min(1).max(8).default(4),
  /** Hard cap across all dice audio voices (clacks + continuous beds). */
  maxTotalDiceVoices: z.number().int().min(2).max(12).default(6),
  /** Base gain for the continuous rattle bed when at full weight. */
  rattleBaseGain: z.number().min(0).max(1).finite().default(0.75),
  /** Base gain for the continuous sand avalanche roar when at full weight. */
  sandBaseGain: z.number().min(0).max(1).finite().default(0.85),
  /** Pitch jitter bounds for individual dice clacks. */
  clackPitchMin: z.number().min(0.5).max(2).finite().default(0.92),
  clackPitchMax: z.number().min(0.5).max(2).finite().default(1.1),
});

export type DiceAudioConfig = z.infer<typeof DiceAudioConfigSchema>;

export const DEFAULT_DICE_AUDIO_CONFIG: DiceAudioConfig = DiceAudioConfigSchema.parse({});

export type DiceAudioTier =
  | 'silent'
  | 'clacks'
  | 'clacks_and_rattle'
  | 'rattle'
  | 'rattle_and_sand'
  | 'sand';

export interface DiceLayerMix {
  /** Normalized gain [0, 1] for individual clack bursts. */
  clackGain: number;
  /** Normalized gain [0, 1] for the looping rattle bed. */
  rattleGain: number;
  /** Normalized gain [0, 1] for the looping sand avalanche roar. */
  sandGain: number;
  /** Number of clack one-shots to fire for a roll/drop burst (strictly capped). */
  clackBurstCount: number;
  /** Number of active continuous loop beds (0, 1, or 2). */
  activeContinuousLayers: number;
  /** Total dice voices needed for this frame/burst (never exceeds maxTotalDiceVoices). */
  totalVoices: number;
  /** Named layer blend band for debugging and HUD inspection. */
  tier: DiceAudioTier;
}

/**
 * Converts a plain number or BigNum into log10(count), returning -Infinity for <= 0.
 * Handles huge exponents (1e100+) in O(1) without floating-point overflow.
 */
export function diceCountToLog10(input: DiceCountInput): number {
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input <= 0) return -Infinity;
    return Math.log10(input);
  }
  if (!Number.isFinite(input.mantissa) || !Number.isFinite(input.exp10) || input.mantissa <= 0) {
    return -Infinity;
  }
  return Math.log10(input.mantissa) + input.exp10;
}

function smoothstep01(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

function logRamp(logVal: number, start: number, end: number): number {
  if (end <= start) return logVal >= Math.log10(Math.max(1e-9, end)) ? 1 : 0;
  const lo = Math.log10(Math.max(1e-9, start));
  const hi = Math.log10(Math.max(1e-9, end));
  if (logVal <= lo) return 0;
  if (logVal >= hi) return 1;
  return smoothstep01((logVal - lo) / (hi - lo));
}

/**
 * Maps any dice count (0 to 1e100+) to pooled clack, rattle, and sand layer gains
 * plus a voice-capped burst count.
 */
export function computeDiceLayerMix(
  diceCount: DiceCountInput,
  rawConfig?: Partial<DiceAudioConfig>,
): DiceLayerMix {
  const cfg = rawConfig ? DiceAudioConfigSchema.parse({ ...DEFAULT_DICE_AUDIO_CONFIG, ...rawConfig }) : DEFAULT_DICE_AUDIO_CONFIG;
  const logCount = diceCountToLog10(diceCount);

  if (!Number.isFinite(logCount)) {
    return {
      clackGain: 0,
      rattleGain: 0,
      sandGain: 0,
      clackBurstCount: 0,
      activeContinuousLayers: 0,
      totalVoices: 0,
      tier: 'silent',
    };
  }

  const clackFadeOut = logRamp(logCount, cfg.clackFullBelow, cfg.clackFadeEnd);
  const clackGain = clampGain(1 - clackFadeOut);

  const rattleIn = logRamp(logCount, cfg.rattleFadeInStart, cfg.rattleFullStart);
  const rattleOut = logRamp(logCount, cfg.rattleFadeOutStart, cfg.rattleFadeOutEnd);
  const rattleWeight = clampGain(rattleIn * (1 - rattleOut));
  const rattleGain = clampGain(rattleWeight * cfg.rattleBaseGain);

  const sandWeight = logRamp(logCount, cfg.sandFadeInStart, cfg.sandFullStart);
  const sandGain = clampGain(sandWeight * cfg.sandBaseGain);

  const activeContinuousLayers = (rattleGain > 0.001 ? 1 : 0) + (sandGain > 0.001 ? 1 : 0);
  const maxRemainingForClacks = Math.max(0, cfg.maxTotalDiceVoices - activeContinuousLayers);

  let clackBurstCount = 0;
  if (clackGain > 0.001 && maxRemainingForClacks > 0) {
    // Below ~1000 we can read the exact count; above that clacks are already faded out or capped.
    const approxCount = logCount > 6 ? 1e6 : Math.pow(10, logCount);
    const desired = approxCount <= 1 ? 1 : Math.min(cfg.maxClackVoicesPerBurst, Math.ceil(Math.log2(approxCount + 1)));
    clackBurstCount = Math.min(desired, cfg.maxClackVoicesPerBurst, maxRemainingForClacks);
  }

  const totalVoices = clackBurstCount + activeContinuousLayers;

  let tier: DiceAudioTier = 'silent';
  const hasClack = clackGain > 0.001;
  const hasRattle = rattleGain > 0.001;
  const hasSand = sandGain > 0.001;
  if (hasSand && hasRattle) tier = 'rattle_and_sand';
  else if (hasSand) tier = 'sand';
  else if (hasRattle && hasClack) tier = 'clacks_and_rattle';
  else if (hasRattle) tier = 'rattle';
  else if (hasClack) tier = 'clacks';

  return {
    clackGain,
    rattleGain,
    sandGain,
    clackBurstCount,
    activeContinuousLayers,
    totalVoices,
    tier,
  };
}

/**
 * DOM-free voice cap pool for dice audio.
 * Ensures clack one-shots and continuous beds never exceed maxTotalDiceVoices.
 */
export class DiceVoicePool {
  private maxTotalVoices: number;
  private maxBurstVoices: number;
  private continuousVoices = 0;
  private activeClacks = 0;

  constructor(config: Pick<DiceAudioConfig, 'maxTotalDiceVoices' | 'maxClackVoicesPerBurst'> = DEFAULT_DICE_AUDIO_CONFIG) {
    this.maxTotalVoices = Math.max(2, Math.floor(config.maxTotalDiceVoices));
    this.maxBurstVoices = Math.max(1, Math.min(this.maxTotalVoices, Math.floor(config.maxClackVoicesPerBurst)));
  }

  configure(config: Pick<DiceAudioConfig, 'maxTotalDiceVoices' | 'maxClackVoicesPerBurst'>): void {
    this.maxTotalVoices = Math.max(2, Math.floor(config.maxTotalDiceVoices));
    this.maxBurstVoices = Math.max(1, Math.min(this.maxTotalVoices, Math.floor(config.maxClackVoicesPerBurst)));
    this.continuousVoices = Math.min(this.continuousVoices, this.maxTotalVoices);
    this.activeClacks = Math.min(this.activeClacks, Math.max(0, this.maxTotalVoices - this.continuousVoices));
  }

  /** Updates how many continuous beds (0, 1, or 2) are currently held. */
  setContinuousLayers(count: number): number {
    const clamped = Math.min(2, Math.max(0, Math.floor(count)));
    this.continuousVoices = Math.min(clamped, this.maxTotalVoices);
    const maxClacksAllowed = Math.max(0, this.maxTotalVoices - this.continuousVoices);
    if (this.activeClacks > maxClacksAllowed) {
      this.activeClacks = maxClacksAllowed;
    }
    return this.continuousVoices;
  }

  /** Reserves up to requested clack voices under both burst and total caps. */
  acquireClackBurst(requested: number): number {
    if (!Number.isFinite(requested) || requested <= 0) return 0;
    const headroom = Math.max(0, this.maxTotalVoices - this.continuousVoices - this.activeClacks);
    const granted = Math.min(Math.floor(requested), this.maxBurstVoices, headroom);
    this.activeClacks += granted;
    return granted;
  }

  /** Releases one finished clack one-shot voice. */
  releaseClackVoice(): void {
    this.activeClacks = Math.max(0, this.activeClacks - 1);
  }

  reset(): void {
    this.continuousVoices = 0;
    this.activeClacks = 0;
  }

  get activeVoices(): number {
    return this.continuousVoices + this.activeClacks;
  }

  get activeClackVoices(): number {
    return this.activeClacks;
  }

  get activeContinuousVoices(): number {
    return this.continuousVoices;
  }

  get cap(): number {
    return this.maxTotalVoices;
  }
}

export const DamageTickPitchOptionsSchema = z.strictObject({
  basePitch: z.number().min(0.5).max(2).finite().default(0.95),
  stepSemitones: z.number().min(0).max(4).finite().default(0.5),
  maxPitch: z.number().min(0.5).max(3).finite().default(2.2),
});

export type DamageTickPitchOptions = z.infer<typeof DamageTickPitchOptionsSchema>;

/**
 * Computes a monotonically rising playback rate for the damage-counter tick as chains grow.
 */
export function computeDamageTickPitch(
  chainIndex: number,
  rawOptions?: Partial<DamageTickPitchOptions>,
): number {
  const opts = DamageTickPitchOptionsSchema.parse(rawOptions ?? {});
  const hi = Math.max(opts.basePitch, opts.maxPitch);
  if (!Number.isFinite(chainIndex) || chainIndex <= 0) return opts.basePitch;
  const semitones = Math.floor(chainIndex) * opts.stepSemitones;
  const pitch = opts.basePitch * Math.pow(2, semitones / 12);
  return Math.min(hi, Math.max(opts.basePitch, pitch));
}
