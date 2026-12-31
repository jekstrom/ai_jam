import { describe, expect, it } from 'vitest';
import { FixedTimestep, Stepper } from '../src/engine/stepper.ts';
import { defaultSceneState, TestScene } from '../src/engine/testScene.ts';

function make() {
  const scene = new TestScene(defaultSceneState(1));
  const stepper = new Stepper(() => scene.step(1 / 60));
  return { scene, stepper };
}

describe('Stepper', () => {
  it('runs events while running', () => {
    const { scene, stepper } = make();
    expect(stepper.run(5)).toBe(5);
    expect(scene.state.tick).toBe(5);
  });

  it('does nothing while paused', () => {
    const { scene, stepper } = make();
    stepper.pause();
    expect(stepper.isPaused).toBe(true);
    expect(stepper.run(10)).toBe(0);
    expect(scene.state.tick).toBe(0);
  });

  it('step applies exactly one event and stays paused', () => {
    const { scene, stepper } = make();
    stepper.pause();
    const rec = stepper.step();
    expect(rec.index).toBe(1);
    expect(scene.state.tick).toBe(1);
    stepper.step();
    expect(scene.state.tick).toBe(2);
    expect(stepper.isPaused).toBe(true);
    expect(stepper.run(3)).toBe(0);
    expect(scene.state.tick).toBe(2);
  });

  it('resume continues running', () => {
    const { scene, stepper } = make();
    stepper.step();
    stepper.resume();
    stepper.run(2);
    expect(scene.state.tick).toBe(3);
    expect(stepper.history.map((h) => h.index)).toEqual([1, 2, 3]);
  });

  it('limits history length', () => {
    let n = 0;
    const s = new Stepper(() => ++n, 3);
    s.run(10);
    expect(s.history).toHaveLength(3);
    expect(s.last?.index).toBe(10);
  });
});

describe('FixedTimestep', () => {
  it('turns elapsed time into whole steps', () => {
    const c = new FixedTimestep(1 / 60);
    expect(c.add(1 / 60)).toBe(1);
    expect(c.add(1 / 120)).toBe(0);
    expect(c.add(1 / 120)).toBe(1);
    expect(c.add(0)).toBe(0);
    expect(c.add(NaN)).toBe(0);
  });

  it('caps steps after a long stall', () => {
    const c = new FixedTimestep(1 / 60, 8);
    expect(c.add(10)).toBe(8);
  });
});

describe('TestScene', () => {
  it('bounces off walls and stays inside the stage', () => {
    const scene = new TestScene(defaultSceneState(3));
    let bounces = 0;
    for (let i = 0; i < 5000; i++) {
      const e = scene.step(1 / 60);
      if (e.kind === 'bounce') bounces++;
      expect(scene.state.x).toBeGreaterThanOrEqual(0);
      expect(scene.state.x).toBeLessThanOrEqual(960 - 48);
      expect(scene.state.y).toBeGreaterThanOrEqual(0);
      expect(scene.state.y).toBeLessThanOrEqual(540 - 48);
    }
    expect(bounces).toBeGreaterThan(0);
  });
});
