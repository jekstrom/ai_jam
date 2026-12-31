import { CANVAS_H, CANVAS_W, FIXED_DT } from './engine/config.ts';
import { SaveSlot } from './engine/save.ts';
import { FixedTimestep, Stepper } from './engine/stepper.ts';
import { defaultSceneState, SQUARE_SIZE, TestScene, type SceneEvent, type SceneState } from './engine/testScene.ts';
import { Hud } from './ui/hud.ts';
import { startViewport, toggleFullscreen } from './ui/viewport.ts';

const SAVE_KEY = 'starter_save';
const SAVE_VERSION = 1;

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
const overlay = document.getElementById('ui-overlay') as HTMLElement;

const saves = new SaveSlot<SceneState>({ key: SAVE_KEY, version: SAVE_VERSION, defaults: () => defaultSceneState() });

let scene = new TestScene(saves.load() ?? defaultSceneState());
const stepper = new Stepper<SceneEvent>(() => scene.step(FIXED_DT));
const clock = new FixedTimestep(FIXED_DT);

let message = saves.load() ? 'loaded save' : '';
let messageUntil = message ? performance.now() + 2500 : 0;

function flash(text: string): void {
  message = text;
  messageUntil = performance.now() + 2500;
}

function resetScene(): void {
  scene = new TestScene(defaultSceneState(scene.state.seed));
  stepper.reset();
  clock.clear();
  flash('reset');
}

const hud = new Hud(overlay, {
  togglePause: () => stepper.togglePause(),
  step: () => stepper.step(),
  save: () => flash(saves.save(scene.state) ? 'saved' : 'save failed'),
  load: () => {
    const loaded = saves.load();
    if (!loaded) return flash('no save');
    scene = new TestScene(loaded);
    stepper.reset();
    flash('loaded');
  },
  reset: resetScene,
  toggleFullscreen: () => void toggleFullscreen(),
  toggleClean: () => document.body.classList.toggle('clean-shot'),
});

// Dev-only capture (F9). The dynamic import is removed from release builds.
let recordingLabel: () => string | null = () => null;
if (import.meta.env.DEV) {
  void import('./dev/capture.ts').then(({ CanvasRecorder }) => {
    const recorder = new CanvasRecorder(canvas, 60);
    recordingLabel = () => (recorder.isRecording ? `● REC ${recorder.elapsedSeconds.toFixed(1)}s` : null);
    hud.setDevHelp('F9 record (dev)');
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'F9') return;
      e.preventDefault();
      if (recorder.isRecording) {
        void recorder.stop().then((r) => r && flash(`saved ${r.fileName} (${r.seconds.toFixed(1)}s)`));
      } else if (!recorder.start()) {
        flash('recording not supported');
      }
    });
  });
}

window.addEventListener('keydown', (e) => {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
  switch (e.key) {
    case 'p': case 'P': stepper.togglePause(); break;
    case '.': stepper.step(); break;
    case 's': case 'S': flash(saves.save(scene.state) ? 'saved' : 'save failed'); break;
    case 'l': case 'L': {
      const loaded = saves.load();
      if (loaded) { scene = new TestScene(loaded); stepper.reset(); flash('loaded'); }
      else flash('no save');
      break;
    }
    case 'r': case 'R': resetScene(); break;
    case 'f': case 'F': void toggleFullscreen(); break;
    case 'h': case 'H': document.body.classList.toggle('clean-shot'); break;
  }
});

const viewport = startViewport(canvas, ctx);

function draw(): void {
  const s = scene.state;
  ctx.fillStyle = '#1b1b1b';
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
  ctx.strokeStyle = '#444';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, CANVAS_W - 2, CANVAS_H - 2);
  ctx.fillStyle = `hsl(${s.hue} 60% 55%)`;
  ctx.fillRect(s.x, s.y, SQUARE_SIZE, SQUARE_SIZE);
}

let last = performance.now();
let fps = 60;
let hudTimer = 0;

function frame(now: number): void {
  const elapsed = (now - last) / 1000;
  last = now;
  if (elapsed > 0) fps = fps * 0.9 + (1 / elapsed) * 0.1;

  const due = clock.add(elapsed);
  if (stepper.isPaused) clock.clear();
  else stepper.run(due);

  viewport.beginFrame();
  draw();

  hudTimer += elapsed;
  if (hudTimer > 0.1 || stepper.isPaused) {
    hudTimer = 0;
    if (now > messageUntil) message = '';
    hud.update(stepper, {
      fps,
      tick: scene.state.tick,
      bounces: scene.state.bounces,
      seed: scene.state.seed,
      message,
      recording: recordingLabel(),
    });
  }
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);

// Exposed for automated checks (evidence screenshots, QA). Read-only use.
(window as unknown as { __starter: unknown }).__starter = {
  get state() { return scene.state; },
  get paused() { return stepper.isPaused; },
};
