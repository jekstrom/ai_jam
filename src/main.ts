import { bootRuntime, markStoreRestored } from './devloop/runtime.ts';
import { hasHotSlot } from './devloop/hotState.ts';
import { getGameStore } from './devloop/store.ts';
import { loadMirror, saveMirror } from './devloop/persist.ts';
import { getTunables } from './tuning/index.ts';
// Value imports (not `import type`): Vite only treats a module as an HMR dependency of this
// file if it is imported at runtime, and the accept callbacks below rely on that.
import * as SceneSystemModule from './systems/sceneSystem.ts';
import * as SceneRendererModule from './systems/sceneRenderer.ts';

let storeRestored = hasHotSlot('gameStore');
// Dev only: if the in-memory store is gone (full reload or dev-server restart), restore the
// sessionStorage mirror when this load is a reload rather than a fresh navigation.
if (!storeRestored && import.meta.env.DEV && !new URLSearchParams(location.search).has('fresh')) {
  const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  const mirror = nav?.type === 'reload' ? loadMirror() : null;
  if (mirror) {
    const store = getGameStore();
    store.sceneId = mirror.sceneId;
    store.scene = mirror.scene;
    if (mirror.stepperMode === 'paused') store.stepper.pause();
    store.lastJump = mirror.lastJump;
    store.reloads = mirror.reloads + 1;
    store.restoredFrom = 'session';
    getTunables().registry.setMany(mirror.tunables, { ignoreUnknown: true });
    storeRestored = true;
  }
}
markStoreRestored(storeRestored);

const { runtime } = bootRuntime(SceneSystemModule.system, SceneRendererModule.renderer);

if (import.meta.env.DEV) {
  const mirrorNow = () => {
    const s = runtime.store;
    saveMirror({
      version: 1,
      savedAt: Date.now(),
      sceneId: s.sceneId,
      scene: s.scene,
      stepperMode: s.stepper.currentMode,
      eventsApplied: s.stepper.eventsApplied,
      lastJump: s.lastJump,
      reloads: s.reloads,
      tunables: runtime.tunables.all(),
    });
  };
  const timer = setInterval(mirrorNow, 250);
  window.addEventListener('pagehide', mirrorNow);
  runtime.addCleanup(() => {
    mirrorNow();
    clearInterval(timer);
    window.removeEventListener('pagehide', mirrorNow);
  });
}



// Hot-swap systems and renderer in place: the store (and the run) is untouched.
// Vite only detects literal import.meta.hot.accept(...) calls, so these cannot be wrapped in a helper.
if (import.meta.hot) {
  import.meta.hot.accept('./systems/sceneSystem.ts', (mod) => {
    try {
      runtime.system.swap((mod as typeof SceneSystemModule | undefined)?.system as typeof SceneSystemModule.system);
      runtime.flash('system hot-swapped');
    } catch (err) {
      console.error('[hot] system swap refused:', err);
    }
  });
  import.meta.hot.accept('./systems/sceneRenderer.ts', (mod) => {
    try {
      runtime.renderer.swap((mod as typeof SceneRendererModule | undefined)?.renderer as typeof SceneRendererModule.renderer);
      runtime.flash('renderer hot-swapped');
    } catch (err) {
      console.error('[hot] renderer swap refused:', err);
    }
  });
}

// Dev-only modules. Each dynamic import is removed from release builds.
if (import.meta.env.DEV) {
  void import('./dev/capture.ts').then(({ CanvasRecorder }) => {
    const recorder = new CanvasRecorder(runtime.getCanvas(), { fps: 60, getAudioStream: () => runtime.audio.getActiveMediaStream() });
    // Dev bridge access (capture.recordStart / capture.recordStop).
    (globalThis as unknown as { __devCapture?: InstanceType<typeof CanvasRecorder> }).__devCapture = recorder;
    runtime.addCleanup(() => {
      delete (globalThis as unknown as { __devCapture?: InstanceType<typeof CanvasRecorder> }).__devCapture;
    });
    runtime.recordingLabel = () => (recorder.isRecording ? `● REC ${recorder.hasAudio ? '(A+V) ' : ''}${recorder.elapsedSeconds.toFixed(1)}s` : null);
    runtime.devHelp.push('F9 record (dev)');
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'F9') return;
      e.preventDefault();
      if (recorder.isRecording) {
        void recorder.stop().then((r) => r && runtime.flash(`saved ${r.fileName} (${r.seconds.toFixed(1)}s)`));
      } else if (!recorder.start()) {
        runtime.flash('recording not supported');
      }
    };
    window.addEventListener('keydown', onKey);
    runtime.addCleanup(() => window.removeEventListener('keydown', onKey));
  });
  void import('./dev/bridgeClient.ts').then(({ connectBridge }) => {
    const disconnect = connectBridge(runtime);
    runtime.addCleanup(disconnect);
  });
  if (new URLSearchParams(location.search).get('tune') !== '0') {
    void import('./dev/tuningPanel.ts').then(({ mountTuningPanel }) => {
      const unmount = mountTuningPanel(runtime);
      runtime.addCleanup(unmount);
    });
  }
}

runtime.mount({ applyUrlJump: !storeRestored });

if (new URLSearchParams(location.search).get('spike') === 'dice') {
  void import('./dice/spikeScene.ts').then(async ({ mountDiceSpikeScene }) => {
    const spike = await mountDiceSpikeScene({
      container: document.body,
      perfGuard: runtime.perfGuard,
      onCanvasReady: (canvas) => {
        runtime.setCaptureCanvas(canvas);
        if (import.meta.env.DEV) {
          void import('./dev/capture.ts').then(({ CanvasRecorder }) => {
            const rec = new CanvasRecorder(canvas, { fps: 60, getAudioStream: () => runtime.audio.getActiveMediaStream() });
            (globalThis as unknown as { __devCapture?: InstanceType<typeof CanvasRecorder> }).__devCapture = rec;
          });
        }
      },
    });
    runtime.addCleanup(() => {
      runtime.setCaptureCanvas(null);
      spike.dispose();
    });
  });
}

// Exposed for automated checks (evidence screenshots, QA). Read-only use.
(window as unknown as { __starter: unknown }).__starter = {
  get state() { return runtime.store.scene; },
  get paused() { return runtime.store.stepper.isPaused; },
  get scene() { return runtime.flow.current; },
  get assets() { return runtime.bootAssets.status(); },
  assetInfo(id: string) {
    const atlas = runtime.assets.getAtlas(id);
    const image = runtime.assets.getImage(atlas ? atlas.image : id);
    const audio = runtime.audio.getLoadedAsset(id);
    return {
      image: image ? [image.naturalWidth, image.naturalHeight] : null,
      atlas: atlas ? atlas.id : null,
      audioSeconds: audio ? audio.duration : null,
    };
  },
};

if (import.meta.env.DEV) {
  // Typed debug API for the console and browser automation.
  (window as unknown as { __devloop: unknown }).__devloop = {
    snapshot: () => runtime.snapshot(),
    jump: (req: unknown) => runtime.jump(req, 'api'),
    tunables: runtime.tunables,
    runtime,
  };
}

// Lazy-loaded headless physics benchmark/e2e harness (?spike=dicebench).
// Kept out of the starter bundle and headless simulations.
if (new URLSearchParams(location.search).get('spike') === 'rig') {
  void import('./anim/spikeScene.ts').then(async ({ mountRigSpikeScene }) => {
    const spike = await mountRigSpikeScene({
      container: document.body,
      character: new URLSearchParams(location.search).get('character') === 'sorceress' ? 'sorceress' : 'warrior',
      audio: runtime.audio,
      connectAudio: (player, isActive) => runtime.connectRigAudio(player, isActive),
      onCanvasReady: (canvas) => {
        runtime.setCaptureCanvas(canvas);
        if (import.meta.env.DEV) {
          void import('./dev/capture.ts').then(({ CanvasRecorder }) => {
            const rec = new CanvasRecorder(canvas, { fps: 60, getAudioStream: () => runtime.audio.getActiveMediaStream() });
            (globalThis as unknown as { __devCapture?: InstanceType<typeof CanvasRecorder> }).__devCapture = rec;
          });
        }
      },
    });
    runtime.addCleanup(() => {
      runtime.setCaptureCanvas(null);
      spike.dispose();
    });
  });
}

if (new URLSearchParams(location.search).get('spike') === 'dicebench') {
  void import('./dice/benchHarness.ts').then(({ mountDiceBenchHarness }) => mountDiceBenchHarness());
}

if (new URLSearchParams(location.search).get('spike') === 'hydra') {
  void import('./dice/hydraSpikeScene.ts').then(async ({ mountHydraSpikeScene }) => {
    const spike = await mountHydraSpikeScene({
      container: document.body,
      onCanvasReady: (canvas) => {
        runtime.setCaptureCanvas(canvas);
      },
    });
    runtime.addCleanup(() => {
      runtime.setCaptureCanvas(null);
      spike.dispose();
    });
  });
}
