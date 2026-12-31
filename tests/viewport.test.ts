import { describe, expect, it } from 'vitest';
import { computeViewport } from '../src/ui/viewport.ts';

describe('responsive viewport', () => {
  it.each([
    [1280, 720, 1],
    [1920, 1080, 1],
    [2560, 1440, 1],
    [640, 360, 1],
    [1920, 1080, 2],
  ])('fills a %ix%i window at pixel ratio %i', (w, h, dpr) => {
    const v = computeViewport(w, h, dpr);
    expect(v.left).toBeCloseTo(0);
    expect(v.top).toBeCloseTo(0);
    expect(960 * v.scale).toBeCloseTo(w);
    expect(540 * v.scale).toBeCloseTo(h);
    expect(v.backingWidth).toBe(w * dpr);
    expect(v.backingHeight).toBe(h * dpr);
  });

  it('centers the stage with letterboxing on other aspect ratios', () => {
    const wide = computeViewport(3440, 1440, 1);
    expect(540 * wide.scale).toBeCloseTo(1440);
    expect(wide.left).toBeCloseTo(440);
    expect(wide.top).toBeCloseTo(0);

    const tall = computeViewport(720, 1280, 1);
    expect(960 * tall.scale).toBeCloseTo(720);
    expect(tall.left).toBeCloseTo(0);
    expect(tall.top).toBeCloseTo(437.5);
  });

  it('caps high-density backing stores and handles invalid pixel ratios', () => {
    const v = computeViewport(3840, 2160, 3);
    expect([v.backingWidth, v.backingHeight]).toEqual([3840, 2160]);
    const dense = computeViewport(960, 540, 3);
    expect([dense.backingWidth, dense.backingHeight]).toEqual([1920, 1080]);
    const fallback = computeViewport(1280, 720, NaN);
    expect([fallback.backingWidth, fallback.backingHeight]).toEqual([1280, 720]);
  });
});
