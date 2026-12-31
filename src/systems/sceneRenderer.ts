/**
 * Renderer for the neutral test scene, as a hot-swappable module.
 */
import { CANVAS_H, CANVAS_W } from '../engine/config.ts';
import type { SceneState } from '../engine/testScene.ts';
import type { HotSwappable } from '../devloop/hotSwap.ts';

export interface RenderTuning {
  squareSize: number;
  showBorder: boolean;
  saturation: number;
  lightness: number;
  background: string;
}

export interface SceneRenderer extends HotSwappable {
  readonly id: 'scene-renderer';
  draw(ctx: CanvasRenderingContext2D, state: SceneState, tuning: RenderTuning): void;
}

const BACKGROUNDS: Record<string, string> = {
  dark: '#1b1b1b',
  darker: '#0a0a0a',
  slate: '#1f2630',
};

export const renderer: SceneRenderer = {
  id: 'scene-renderer',
  revision: 1,
  draw(ctx, s, t) {
    ctx.fillStyle = BACKGROUNDS[t.background] ?? BACKGROUNDS.dark;
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    if (t.showBorder) {
      ctx.strokeStyle = '#444';
      ctx.lineWidth = 2;
      ctx.strokeRect(1, 1, CANVAS_W - 2, CANVAS_H - 2);
    }
    ctx.fillStyle = `hsl(${s.hue} ${t.saturation}% ${t.lightness}%)`;
    ctx.fillRect(s.x, s.y, t.squareSize, t.squareSize);
  },
};

// No self-accept here: the update propagates to src/main.ts, which accepts this
// module and swaps the new implementation into its HotSlot.
