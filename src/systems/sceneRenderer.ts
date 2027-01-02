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
  scaleX?: number;
  scaleY?: number;
}

export interface SceneRenderer extends HotSwappable {
  readonly id: 'scene-renderer';
  draw(ctx: CanvasRenderingContext2D, state: SceneState, tuning: RenderTuning): void;
}

export const renderer: SceneRenderer = {
  id: 'scene-renderer',
  revision: 2,
  draw(ctx) {
    // Keep the base stage canvas clean obsidian so no legacy starter square ever renders behind PIP — the Sword.
    ctx.fillStyle = '#07080c';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
  },
};

// No self-accept here: the update propagates to src/main.ts, which accepts this
// module and swaps the new implementation into its HotSlot.
