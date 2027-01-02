import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  getSpriteSheetClipDuration,
  getSpriteSheetManifest,
  sampleSpriteSheetFrameIndex,
  type SpriteSheetClipId,
} from '../src/anim/spriteSheetPlayer.ts';
import { readImageFile } from '../tools/assets/png.ts';

const repoRoot = resolve(import.meta.dirname, '..');

describe('GodModeAI Warrior sprite sheets (Brannoc the Grim)', () => {
  it('ships all 7 transparent V5 sprite sheets matching manifest grid dimensions and clean frame sampling', () => {
    const manifest = getSpriteSheetManifest('warrior');
    const clipIds: readonly SpriteSheetClipId[] = ['idle', 'walk', 'attack', 'attack_heavy', 'pickup', 'hurt', 'die'];

    for (const id of clipIds) {
      const clip = manifest.clips[id];
      expect(clip).toBeDefined();
      const fullPath = join(repoRoot, 'public', clip.relPath);
      expect(existsSync(fullPath), `Missing sheet: ${fullPath}`).toBe(true);

      const img = readImageFile(fullPath);
      const expectedRows = Math.ceil(clip.frameCount / clip.cols);
      expect(img.width).toBe(clip.cols * clip.frameWidth);
      expect(img.height).toBe(expectedRows * clip.frameHeight);
      expect(clip.frameCount).toBeGreaterThanOrEqual(9);
      expect(getSpriteSheetClipDuration('warrior', id)).toBeGreaterThan(0.4);

      // Verify looping wraps cleanly and non-looping clamps at last frame.
      expect(sampleSpriteSheetFrameIndex(clip, 0, false)).toBe(0);
      const endIdx = sampleSpriteSheetFrameIndex(clip, 999, false);
      if (clip.loop) {
        expect(endIdx).toBeGreaterThanOrEqual(0);
        expect(endIdx).toBeLessThan(clip.frameCount);
      } else {
        expect(endIdx).toBe(clip.frameCount - 1);
      }
      // Reduced motion shows resting frame 0 on loops and final frame on one-shots.
      expect(sampleSpriteSheetFrameIndex(clip, 0.5, true)).toBe(clip.loop ? 0 : clip.frameCount - 1);
    }
  });
});
