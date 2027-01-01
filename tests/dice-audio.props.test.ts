import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { check } from './support/params.ts';
import { ALL_AUDIO_BUSES, AudioMixerModel } from '../src/systems/audioMixer.ts';
import { createMemoryStore } from '../src/systems/saveSlots.ts';
import {
  DEFAULT_DICE_AUDIO_CONFIG,
  DiceVoicePool,
  computeDamageTickPitch,
  computeDiceLayerMix,
  type BigNumCount,
} from '../src/systems/diceAudio.ts';
import {
  ALL_SFX_CUES,
  OATH_SFX_CATALOG,
  pickVariationId,
  type SfxCueId,
} from '../src/systems/sfxCatalog.ts';

const arbBigNum: fc.Arbitrary<BigNumCount> = fc.record({
  mantissa: fc.double({ min: 1, max: 9.999999, noNaN: true, noDefaultInfinity: true }),
  exp10: fc.integer({ min: 0, max: 300 }),
});

const arbDiceCount = fc.oneof(
  fc.double({ min: -10, max: 1e9, noNaN: false }),
  fc.integer({ min: 0, max: 100000 }),
  arbBigNum,
);

const arbCue: fc.Arbitrary<SfxCueId> = fc.constantFrom(...ALL_SFX_CUES);

describe('dice audio layer mapping properties', () => {
  it('keeps all gains in [0, 1] and voices under the cap for any count up to 1e300', async () => {
    await check(
      'dice layer gains and voice cap bounds',
      fc.property(
        arbDiceCount,
        fc.integer({ min: 1, max: 6 }),
        fc.integer({ min: 2, max: 10 }),
        (count, maxBurst, maxTotal) => {
          const capBurst = Math.min(maxBurst, maxTotal);
          const mix = computeDiceLayerMix(count, {
            maxClackVoicesPerBurst: capBurst,
            maxTotalDiceVoices: maxTotal,
          });
          expect(mix.clackGain).toBeGreaterThanOrEqual(0);
          expect(mix.clackGain).toBeLessThanOrEqual(1);
          expect(mix.rattleGain).toBeGreaterThanOrEqual(0);
          expect(mix.rattleGain).toBeLessThanOrEqual(1);
          expect(mix.sandGain).toBeGreaterThanOrEqual(0);
          expect(mix.sandGain).toBeLessThanOrEqual(1);
          expect(mix.clackBurstCount).toBeGreaterThanOrEqual(0);
          expect(mix.clackBurstCount).toBeLessThanOrEqual(capBurst);
          expect(mix.activeContinuousLayers).toBeGreaterThanOrEqual(0);
          expect(mix.activeContinuousLayers).toBeLessThanOrEqual(2);
          expect(mix.totalVoices).toBe(mix.clackBurstCount + mix.activeContinuousLayers);
          expect(mix.totalVoices).toBeLessThanOrEqual(maxTotal);
        },
      ),
    );
  });

  it('fades clacks monotonically down and sand monotonically up as dice count grows', async () => {
    await check(
      'dice layer monotonic crossfades',
      fc.property(
        fc.double({ min: 1, max: 1e7, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 1, max: 1e7, noNaN: true, noDefaultInfinity: true }),
        (a, b) => {
          const lo = Math.min(a, b);
          const hi = Math.max(a, b);
          const mixLo = computeDiceLayerMix(lo);
          const mixHi = computeDiceLayerMix(hi);
          expect(mixHi.clackGain).toBeLessThanOrEqual(mixLo.clackGain + 1e-12);
          expect(mixHi.sandGain).toBeGreaterThanOrEqual(mixLo.sandGain - 1e-12);
        },
      ),
    );
  });

  it('maps zero or non-positive counts to silent and huge pools to pure sand under the voice cap', async () => {
    await check(
      'dice layer silent and huge-pool regimes',
      fc.property(
        fc.double({ min: -1e6, max: 0, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: 5, max: 200 }),
        (nonPositive, exp10) => {
          const silent = computeDiceLayerMix(nonPositive);
          expect(silent.tier).toBe('silent');
          expect(silent.totalVoices).toBe(0);

          const huge = computeDiceLayerMix({ mantissa: 4.8, exp10 });
          expect(huge.tier).toBe('sand');
          expect(huge.clackGain).toBe(0);
          expect(huge.rattleGain).toBe(0);
          expect(huge.sandGain).toBeCloseTo(DEFAULT_DICE_AUDIO_CONFIG.sandBaseGain, 6);
          expect(huge.clackBurstCount).toBe(0);
          expect(huge.activeContinuousLayers).toBe(1);
          expect(huge.totalVoices).toBeLessThanOrEqual(DEFAULT_DICE_AUDIO_CONFIG.maxTotalDiceVoices);
        },
      ),
    );
  });
});

describe('dice voice pool properties', () => {
  it('never exceeds maxTotalDiceVoices across arbitrary burst, release, and layer sequences', async () => {
    await check(
      'dice voice pool hard cap invariant',
      fc.property(
        fc.integer({ min: 2, max: 10 }),
        fc.integer({ min: 1, max: 6 }),
        fc.array(
          fc.oneof(
            fc.record({ op: fc.constant('burst' as const), count: fc.integer({ min: -2, max: 50 }) }),
            fc.record({ op: fc.constant('release' as const) }),
            fc.record({ op: fc.constant('layers' as const), count: fc.integer({ min: -1, max: 5 }) }),
            fc.record({ op: fc.constant('reset' as const) }),
          ),
          { minLength: 1, maxLength: 60 },
        ),
        (maxTotal, maxBurst, ops) => {
          const pool = new DiceVoicePool({
            maxTotalDiceVoices: maxTotal,
            maxClackVoicesPerBurst: Math.min(maxBurst, maxTotal),
          });
          for (const step of ops) {
            if (step.op === 'burst') {
              const granted = pool.acquireClackBurst(step.count);
              expect(granted).toBeGreaterThanOrEqual(0);
              expect(granted).toBeLessThanOrEqual(Math.min(maxBurst, maxTotal));
            } else if (step.op === 'release') {
              pool.releaseClackVoice();
            } else if (step.op === 'layers') {
              const held = pool.setContinuousLayers(step.count);
              expect(held).toBeGreaterThanOrEqual(0);
              expect(held).toBeLessThanOrEqual(Math.min(2, maxTotal));
            } else {
              pool.reset();
              expect(pool.activeVoices).toBe(0);
            }
            expect(pool.activeVoices).toBeGreaterThanOrEqual(0);
            expect(pool.activeVoices).toBeLessThanOrEqual(pool.cap);
          }
        },
      ),
    );
  });
});

describe('damage tick pitch and SFX catalog variation properties', () => {
  it('climbs monotonically with chain index and stays within configured pitch bounds', async () => {
    await check(
      'damage tick pitch monotonicity and bounds',
      fc.property(
        fc.integer({ min: 0, max: 80 }),
        fc.integer({ min: 0, max: 80 }),
        fc.double({ min: 0.6, max: 1.2, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.1, max: 1.5, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 1.5, max: 2.8, noNaN: true, noDefaultInfinity: true }),
        (i, j, basePitch, stepSemitones, maxPitch) => {
          const lo = Math.min(i, j);
          const hi = Math.max(i, j);
          const pLo = computeDamageTickPitch(lo, { basePitch, stepSemitones, maxPitch });
          const pHi = computeDamageTickPitch(hi, { basePitch, stepSemitones, maxPitch });
          expect(pLo).toBeGreaterThanOrEqual(basePitch - 1e-12);
          expect(pHi).toBeLessThanOrEqual(maxPitch + 1e-12);
          expect(pHi).toBeGreaterThanOrEqual(pLo - 1e-12);
        },
      ),
    );
  });

  it('links every catalog cue to promoted audio assets that exist on disk', async () => {
    const root = new URL('../', import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL('content/assets/manifest.json', root), 'utf8')) as {
      assets: { id: string; kind: string; path: string }[];
    };
    const assets = new Map(manifest.assets.map((asset) => [asset.id, asset]));
    await check(
      'sfx catalog assets are promoted',
      fc.property(arbCue, (cue) => {
        const def = OATH_SFX_CATALOG[cue];
        expect(def.id).toBe(cue);
        expect(def.assetIds.length).toBeGreaterThan(0);
        expect(new Set(def.assetIds).size).toBe(def.assetIds.length);
        expect(def.pitchMin).toBeLessThanOrEqual(def.pitchMax);
        for (const id of def.assetIds) {
          const asset = assets.get(id);
          expect(asset?.kind).toBe('audio');
          expect(asset && existsSync(new URL(asset.path, root))).toBe(true);
        }
      }),
    );
  });

  it('always picks a valid catalog asset ID and avoids immediate repeats when 2+ variants exist', async () => {
    await check(
      'sfx catalog variation anti-repeat',
      fc.property(
        arbCue,
        fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
        (cue, r) => {
          const def = OATH_SFX_CATALOG[cue];
          const first = pickVariationId(cue, () => r);
          expect(def.assetIds).toContain(first);

          const second = pickVariationId(cue, () => r, first);
          expect(def.assetIds).toContain(second);
          if (def.assetIds.length >= 2) {
            expect(second).not.toBe(first);
          }
        },
      ),
    );
  });
});

describe('audio mixer hitstop silence properties', () => {
  it('silences all buses during the hitstop window and restores normal gains once elapsed', async () => {
    await check(
      'audio mixer hitstop silence and recovery',
      fc.property(
        fc.double({ min: 0.02, max: 1.0, noNaN: true, noDefaultInfinity: true }),
        (duration) => {
          const mixer = new AudioMixerModel({ storage: createMemoryStore() });
          mixer.setMuted(false);
          const before = Object.fromEntries(ALL_AUDIO_BUSES.map((b) => [b, mixer.effectiveGain(b)]));

          mixer.triggerHitstop(duration);
          expect(mixer.hitstopFactor).toBe(0);
          for (const bus of ALL_AUDIO_BUSES) {
            expect(mixer.effectiveGain(bus)).toBe(0);
          }

          mixer.updateHitstop(duration * 0.5);
          expect(mixer.hitstopFactor).toBe(0);

          mixer.updateHitstop(duration * 0.6);
          expect(mixer.hitstopFactor).toBe(1);
          for (const bus of ALL_AUDIO_BUSES) {
            expect(mixer.effectiveGain(bus)).toBeCloseTo(before[bus], 9);
          }
        },
      ),
    );
  });
});
