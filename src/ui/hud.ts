/** Minimal DOM HUD layer on top of the canvas: stats, stepper controls, save/load. */
import type { SceneEvent } from '../engine/testScene.ts';
import type { StepRecord, Stepper } from '../engine/stepper.ts';

export interface HudActions {
  togglePause(): void;
  step(): void;
  save(): void;
  load(): void;
  reset(): void;
  toggleFullscreen(): void;
  toggleClean(): void;
}

export interface HudStatus {
  fps: number;
  tick: number;
  bounces: number;
  seed: number;
  message: string;
  recording: string | null;
}

function button(label: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.title = title;
  b.addEventListener('click', () => {
    onClick();
    b.blur();
  });
  return b;
}

export class Hud {
  private readonly stats = document.createElement('div');
  private readonly controls = document.createElement('div');
  private readonly logPanel = document.createElement('div');
  private readonly help = document.createElement('div');
  private readonly pauseButton: HTMLButtonElement;

  constructor(root: HTMLElement, actions: HudActions) {
    this.stats.className = 'hud-panel hud-top-left';
    this.controls.className = 'hud-top-right';
    this.logPanel.className = 'hud-panel hud-bottom-left';
    this.help.className = 'hud-panel hud-bottom-right';

    this.pauseButton = button('Pause (P)', 'Pause or resume the simulation', actions.togglePause);
    this.controls.append(
      this.pauseButton,
      button('Step (.)', 'Apply one simulation event', actions.step),
      button('Save (S)', 'Save to localStorage', actions.save),
      button('Load (L)', 'Load from localStorage', actions.load),
      button('Reset (R)', 'Reset the scene', actions.reset),
      button('Fullscreen (F)', 'Toggle full screen', actions.toggleFullscreen),
      button('Clean (H)', 'Hide HUD overlays', actions.toggleClean),
    );
    this.help.textContent = 'P pause · . step · S save · L load · R reset · F fullscreen · H clean shot';
    root.append(this.stats, this.controls, this.logPanel, this.help);
  }

  setDevHelp(text: string): void {
    this.help.textContent += ' · ' + text;
  }

  update(stepper: Stepper<SceneEvent>, status: HudStatus): void {
    this.pauseButton.textContent = stepper.isPaused ? 'Resume (P)' : 'Pause (P)';
    const lines = [
      `FPS ${status.fps.toFixed(0)}`,
      `mode ${stepper.currentMode}`,
      `tick ${status.tick}`,
      `bounces ${status.bounces}`,
      `seed ${status.seed}`,
    ];
    if (status.recording) lines.push(status.recording);
    if (status.message) lines.push(status.message);
    this.stats.textContent = lines.join(' · ');

    const recent = stepper.history.slice(-6);
    const items = recent
      .map((r: StepRecord<SceneEvent>) => {
        const e = r.event;
        const what = e.kind === 'bounce' ? `bounce ${e.walls.join('+')}` : 'tick';
        return `<li>#${r.index} tick ${e.tick}: ${what}</li>`;
      })
      .join('');
    this.logPanel.innerHTML = `<div>Step log (last ${recent.length})</div><ol class="hud-log">${items}</ol>`;
  }
}
