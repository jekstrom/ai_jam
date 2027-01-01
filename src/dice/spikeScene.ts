import { createButton, createToggle } from '../ui/uiKit.ts';
import { formatBigNum } from './handoff.ts';
import { DiceRenderer, type DiceRenderStats, type RendererBackendKind } from './diceRenderer.ts';
import type { PerfGuard } from './perfGuard.ts';
import { StubDiceFeed } from './stubFeed.ts';
import { PhysicsDiceFeed, type PhysicsFeedStatus } from './physicsFeed.ts';
import { clampHeroDieCap } from './handoff.ts';

export interface DiceSpikeOptions {
  container: HTMLElement;
  perfGuard: PerfGuard;
  feed?: StubDiceFeed | PhysicsDiceFeed;
  onCanvasReady?: (canvas: HTMLCanvasElement) => void;
}

export interface DiceSpikeBenchmarkRow {
  label: string;
  backend: RendererBackendKind;
  gpuInfo: string;
  tier1: number;
  tier2: number;
  baked: number;
  fluidEnabled: boolean;
  fluidParticles: number;
  drawCalls: number;
  avgFrameMs: number;
  p95FrameMs: number;
  avgUploadMs: number;
  avgSubmitMs: number;
  avgCpuMs: number;
  avgGpuMs: number | null;
  within1_5msCpuBudget: boolean;
  avgMainMs: number;
  avgUploadBytes: number;
}

export interface DiceSpikeHandle {
  canvas: HTMLCanvasElement;
  getStats(): DiceRenderStats;
  getBackend(): RendererBackendKind;
  getFeedStatus(): Promise<PhysicsFeedStatus>;
  setPerfGuardEnabled(enabled: boolean): void;
  setConfig(cfg: {
    tier1?: number;
    tier2?: number;
    heroCap?: number;
    fluidEnabled?: boolean;
    fluidParticles?: number;
    overflowRate?: number;
    tier1Visible?: boolean;
    tier2Visible?: boolean;
    tier3Visible?: boolean;
  }): void;
  triggerNewlySettled(count?: number): void;
  triggerCarve(x?: number, z?: number, radius?: number): void;
  spawnFaceMix(count?: number, faces?: readonly number[]): void;
  reshapeMix(count?: number, faces?: readonly number[]): void;
  setCamera(px: number, py: number, pz: number, tx?: number, ty?: number, tz?: number): void;
  clearCameraLock(): void;
  setAutoTune(enabled: boolean): void;
  resetRoom(): void;
  setHudVisible(visible: boolean): void;
  measureFrames(frames?: number, warmup?: number): Promise<DiceSpikeBenchmarkRow>;
  dispose(): void;
}

/**
 * Debug spike scene activated via ?spike=dice.
 * Runs the simulation at fixed 60 Hz, interpolates rendering at display refresh
 * (120/144/240 Hz), drives the 3-tier + fluid Three.js renderer, and overlays
 * the flowing big-number counter and controls using the existing 2D UI kit.
 */
export async function mountDiceSpikeScene(options: DiceSpikeOptions): Promise<DiceSpikeHandle> {
  const params = new URLSearchParams(location.search);
  const prefParam = params.get('renderer');
  const preferredBackend =
    prefParam === 'webgl2' ? 'webgl2' : prefParam === 'webgpu' ? 'webgpu' : 'auto';
  const initTier1 = Math.max(0, Number(params.get('tier1') ?? 2000) || 2000);
  const initTier2 = Math.max(0, Number(params.get('tier2') ?? 0) || 0);
  const initFluid = params.get('fluid') === '1';
  const initFluidCount = Math.max(1000, Number(params.get('fluidCount') ?? (preferredBackend === 'webgl2' ? 25000 : 100000)) || 100000);

  const root = document.createElement('div');
  root.id = 'dice-spike-root';
  root.style.cssText = 'position:fixed;inset:0;z-index:20;background:#0b0c12;overflow:hidden;font-family:var(--ui-font, system-ui, sans-serif);';

  const canvas = document.createElement('canvas');
  canvas.id = 'dice-spike-canvas';
  canvas.style.cssText = 'display:block;width:100%;height:100%;';
  root.appendChild(canvas);
  options.container.appendChild(root);

  const feed = options.feed ?? (
    params.get('feed') === 'stub'
      ? new StubDiceFeed({ seed: 20270101, initialTier1: initTier1, initialTier2: initTier2 })
      : new PhysicsDiceFeed({ seed: 20270101, initialTier1: initTier1, initialTier2: initTier2 })
  );

  if (feed instanceof PhysicsDiceFeed) await feed.init();

  const renderer = await DiceRenderer.create({
    canvas,
    width: window.innerWidth || 1280,
    height: window.innerHeight || 720,
    preferredBackend,
    fluidEnabled: initFluid,
    fluidParticleCount: initFluidCount,
  });

  options.onCanvasReady?.(canvas);

  // --- Flowing Big-Number Counter Overlay (top center) ---
  const counterEl = document.createElement('div');
  counterEl.dataset.testid = 'dice-big-counter';
  counterEl.style.cssText = [
    'position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:30;',
    'padding:8px 20px;border-radius:10px;background:rgba(12,14,22,0.82);',
    'border:1px solid rgba(255,204,112,0.38);color:#f8edd6;text-align:center;',
    'pointer-events:none;box-shadow:0 6px 24px rgba(0,0,0,0.45);',
  ].join('');
  const counterValEl = document.createElement('div');
  counterValEl.style.cssText = 'font-size:28px;font-weight:700;letter-spacing:0.04em;font-variant-numeric:tabular-nums;color:#ffd57a;';
  counterValEl.textContent = '0';
  const counterSubEl = document.createElement('div');
  counterSubEl.style.cssText = 'font-size:12px;color:#a8b4cc;margin-top:2px;font-variant-numeric:tabular-nums;';
  counterSubEl.textContent = 'T1: 0 · T2: 0 · T3 Dune: 0 · Fluid: 0';
  counterEl.append(counterValEl, counterSubEl);
  root.appendChild(counterEl);

  // --- Compact Telemetry + Controls Overlay (left) ---
  const hudPanel = document.createElement('div');
  hudPanel.dataset.testid = 'dice-spike-hud';
  hudPanel.style.cssText = [
    'position:fixed;top:14px;left:14px;z-index:30;width:270px;',
    'padding:10px 12px;border-radius:10px;background:rgba(12,14,22,0.86);',
    'border:1px solid rgba(255,255,255,0.14);color:#e6edf7;font-size:12px;',
    'display:flex;flex-direction:column;gap:8px;',
  ].join('');

  const metricsEl = document.createElement('pre');
  metricsEl.style.cssText = 'margin:0;font:11px/1.45 ui-monospace, monospace;color:#cfe0ff;white-space:pre-wrap;';
  hudPanel.appendChild(metricsEl);

  const btnRow1 = document.createElement('div');
  btnRow1.style.cssText = 'display:grid;grid-template-columns:repeat(3,1fr);gap:4px;';
  const btnRow2 = document.createElement('div');
  btnRow2.style.cssText = 'display:grid;grid-template-columns:repeat(2,1fr);gap:4px;';
  const btnRow3 = document.createElement('div');
  btnRow3.style.cssText = 'display:grid;grid-template-columns:repeat(2,1fr);gap:4px;';

  const setPreset = (t1: number, t2: number, overflow = 0) => {
    if (feed instanceof PhysicsDiceFeed) {
      // 5,000 real dice: 2,000 hero dice plus 3,000 Tier 2 dice.
      const t1Real = t1 === 3000 && t2 === 2000 ? 2000 : t1;
      const t2Real = t1 === 3000 && t2 === 2000 && overflow === 1200 ? 3000 : t2;
      feed.setTargetCounts(t1Real, t2Real);
      feed.setOverflowRate(overflow === 1200 ? 0 : overflow);
      renderer.resetRoom();
      return;
    }
    if (t1 > options.perfGuard.getCurrentCap()) {
      options.perfGuard.updateSettings({ maxHeroCap: Math.min(3000, Math.max(2000, t1)) });
      options.perfGuard.setManualCap(Math.min(3000, t1));
    }
    feed.setTargetCounts?.(t1, t2);
    if ('setOverflowRate' in feed && typeof feed.setOverflowRate === 'function') {
      feed.setOverflowRate(overflow);
    }
  };

  btnRow1.append(
    createButton({ label: '500', onClick: () => setPreset(500, 0, 0) }),
    createButton({ label: '2k', onClick: () => setPreset(2000, 0, 0) }),
    createButton({ label: '5k', onClick: () => setPreset(3000, 2000, 1200) }),
  );
  btnRow2.append(
    createButton({ label: 'T2: 50k', onClick: () => setPreset(500, 50_000, 0) }),
    createButton({ label: 'T2: 150k', onClick: () => setPreset(500, 150_000, 0) }),
  );
  btnRow3.append(
    createButton({
      label: feed instanceof PhysicsDiceFeed ? 'Drop Dice' : 'Stamp Dune',
      onClick: () => feed.triggerNewlySettled?.(360),
    }),
    createButton({
      label: 'Crater Burst',
      onClick: () => feed.triggerCarve?.(0, 0, 5.5),
    }),
  );

  const fluidToggle = createToggle({
    label: 'Act 3 Fluid',
    checked: initFluid,
    onChange: (checked) => renderer.setFluidEnabled(checked),
  });

  const meltBtn = createButton({
    label: 'Melt Overflow → Fluid',
    variant: 'primary',
    onClick: () => {
      renderer.setFluidEnabled(true);
      setPreset(2600, 4000, 8000);
      options.perfGuard.setManualCap(600);
    },
  });

  const nFaceRow = document.createElement('div');
  nFaceRow.style.cssText = 'display:grid;grid-template-columns:repeat(2,1fr);gap:4px;';
  const mixedFaces = [2, 3, 7, 13, 37, 100, 250, 1_000_000];
  const reshapeFaces = [3, 7, 13, 37, 100, 250, 1_000_000];
  nFaceRow.append(
    createButton({
      label: 'Mix N faces',
      onClick: () => {
        if (feed instanceof PhysicsDiceFeed) feed.spawnFaceMix(480, mixedFaces);
      },
    }),
    createButton({
      label: 'Reshape up',
      onClick: () => {
        if (feed instanceof PhysicsDiceFeed) feed.reshapeMix(240, reshapeFaces);
      },
    }),
  );
  hudPanel.append(btnRow1, btnRow2, btnRow3, nFaceRow, fluidToggle.row, meltBtn);
  root.appendChild(hudPanel);

  // The perf guard sets this feed's render limit; the engine owns auto-tuning.
  options.perfGuard.attach(feed);

  // Hide HUD with 'H' for clean captures.
  let hudVisible = true;
  const setHudVisible = (v: boolean) => {
    hudVisible = v;
    hudPanel.style.display = v ? 'flex' : 'none';
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'h' || e.key === 'H') setHudVisible(!hudVisible);
  };
  window.addEventListener('keydown', onKeyDown);

  const onResize = () => {
    renderer.resize(window.innerWidth || 1280, window.innerHeight || 720);
  };
  window.addEventListener('resize', onResize);

  // The selected feed owns simulation timing; this loop renders the frame it returns.
  let rafId = 0;
  let disposed = false;
  let guardWarmupFrames = 3;
  let lastNow = performance.now();
  let hudUpdateAccum = 0;
  let rollingFrameMs = 16.67;

  // Benchmark frame collector (preallocated, zero-GC during sampling).
  let benchActive = false;
  let benchWarmupLeft = 0;
  let benchSamplesLeft = 0;
  let benchFrameMs: number[] = [];
  let benchUploadMs: number[] = [];
  let benchSubmitMs: number[] = [];
  let benchCpuMs: number[] = [];
  let benchGpuMs: number[] = [];
  let benchMainMs = 0;
  let benchUploadBytes = 0;
  let benchCollected = 0;
  let benchResolve: ((row: DiceSpikeBenchmarkRow) => void) | null = null;
  let benchLabel = 'custom';

  const frameLoop = (now: number) => {
    if (disposed) return;
    rafId = requestAnimationFrame(frameLoop);

    const rawDtMs = now - lastNow;
    lastNow = now;
    const mainStart = performance.now();
    const elapsedSec = Math.max(0, rawDtMs * 0.001);
    const dtSec = elapsedSec;
    rollingFrameMs = rollingFrameMs * 0.9 + rawDtMs * 0.1;

    const packet = feed.advance(elapsedSec);
    const stats = renderer.renderFrame(packet, dtSec);
    if (feed instanceof PhysicsDiceFeed) feed.markRendered();
    // The first frames include shader compilation; don't permanently remove dice because of it.
    if (guardWarmupFrames > 0) guardWarmupFrames -= 1;
    else options.perfGuard.sampleFrame(rawDtMs);
    const mainMs = performance.now() - mainStart;

    if (benchActive) {
      if (benchWarmupLeft > 0) {
        benchWarmupLeft -= 1;
      } else if (benchSamplesLeft > 0) {
        benchFrameMs.push(rawDtMs);
        benchMainMs += mainMs;
        benchUploadBytes += stats.uploadBytes;
        benchCollected += 1;
        benchUploadMs.push(stats.uploadMs);
        benchSubmitMs.push(stats.submitMs);
        benchCpuMs.push(stats.totalCpuMs);
        if (stats.gpuMs !== null) benchGpuMs.push(stats.gpuMs);
        benchSamplesLeft -= 1;
        if (benchSamplesLeft === 0 && benchResolve) {
          benchActive = false;
          const avg = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
          const sorted = [...benchFrameMs].sort((a, b) => a - b);
          const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
          const avgCpu = avg(benchCpuMs);
          const row: DiceSpikeBenchmarkRow = {
            label: benchLabel,
            backend: stats.backend,
            gpuInfo: stats.gpuInfo,
            tier1: stats.tier1Count,
            tier2: stats.tier2Count,
            baked: stats.bakedCount,
            fluidEnabled: stats.fluidEnabled,
            fluidParticles: stats.fluidParticles,
            drawCalls: stats.drawCalls,
            avgFrameMs: Number(avg(benchFrameMs).toFixed(2)),
            p95FrameMs: Number(p95.toFixed(2)),
            avgUploadMs: Number(avg(benchUploadMs).toFixed(3)),
            avgSubmitMs: Number(avg(benchSubmitMs).toFixed(3)),
            avgCpuMs: Number(avgCpu.toFixed(3)),
            avgGpuMs: benchGpuMs.length > 0 ? Number(avg(benchGpuMs).toFixed(3)) : null,
            avgMainMs: Number((benchMainMs / Math.max(1, benchCollected)).toFixed(3)),
            avgUploadBytes: Math.round(benchUploadBytes / Math.max(1, benchCollected)),
            within1_5msCpuBudget: avgCpu <= 1.5,
          };
          const done = benchResolve;
          benchResolve = null;
          done(row);
        }
      }
    }

    hudUpdateAccum += dtSec;
    if (hudUpdateAccum >= 0.12) {
      hudUpdateAccum = 0;
      const totalVal = packet.fluid.value.mantissa === 0
        ? formatBigNum({ mantissa: Math.max(1, stats.tier1Count + stats.tier2Count), exp10: 0 })
        : formatBigNum(packet.fluid.value);
      counterValEl.textContent = totalVal;
      counterSubEl.textContent =
        'T1: ' + stats.tier1Count.toLocaleString() +
        ' · T2: ' + stats.tier2Count.toLocaleString() +
        ' · T3 Dune: ' + stats.bakedCount.toLocaleString() +
        ' · Fluid: ' + stats.fluidParticles.toLocaleString();

      if (hudVisible) {
        const fps = rollingFrameMs > 0 ? 1000 / rollingFrameMs : 0;
        const g = options.perfGuard.status();
        metricsEl.textContent = [
          'Backend: ' + stats.backend.toUpperCase(),
          'Feed: ' + (feed instanceof PhysicsDiceFeed ? 'Rapier ' + feed.getStatus().mode : 'stub'),
          'GPU: ' + stats.gpuInfo.slice(0, 34),
          'FPS: ' + fps.toFixed(1) + ' (' + rollingFrameMs.toFixed(2) + ' ms)',
          'CPU: ' + stats.totalCpuMs.toFixed(2) + ' ms (up ' + stats.uploadMs.toFixed(2) + ' / sub ' + stats.submitMs.toFixed(2) + ')',
          'GPU time: ' + (stats.gpuMs !== null ? stats.gpuMs.toFixed(2) + ' ms' : 'n/a'),
          'Draw calls: ' + stats.drawCalls + ' · Tris: ' + stats.triangles.toLocaleString(),
          'Effective cap: ' + g.effectiveCap + ' (guard ' + (g.settings.enabled ? 'ON' : 'OFF') + ')',
          'renderCapLimit: ' + g.renderCapLimit,
          'engineAutoTuneCap: ' + g.engineAutoTuneCap,
          'heroDieCap: ' + g.heroDieCap,
          'workerMeanStepMs: ' + g.workerMeanStepMs.toFixed(2),
          'workerP95StepMs: ' + g.workerP95StepMs.toFixed(2),
          'ticksPerSec: ' + g.ticksPerSec.toFixed(1),
          'droppedSeconds: ' + g.droppedSeconds.toFixed(3),
          'eventRingOverflows: ' + g.eventRingOverflows,
          'Dune RT: ' + stats.duneTargetWidth + 'x' + stats.duneTargetHeight,
        ].join('\n');
      }
    }
  };

  rafId = requestAnimationFrame(frameLoop);

  const handle: DiceSpikeHandle = {
    canvas,
    getStats: () => renderer.getStats(),
    getBackend: () => renderer.getBackend(),
    getFeedStatus: async () => {
      if (feed instanceof PhysicsDiceFeed) {
        await feed.refreshWorkerStats();
        return { ...feed.getStatus() };
      }
      const packet = feed.getCurrentFrame();
      return {
        mode: 'stub', tick: packet.tick, alpha: packet.frame.alpha, receivedFrames: 0,
        workerStepMs: 0, workerMeanMs: 0, workerP95Ms: 0, workerRoundTripMs: 0,
        ticksPerSec: 60, droppedSeconds: 0, eventRingOverflows: 0,
        sleeping: 0, workerHeroCap: feed.getHeroDieCap(), renderCapLimit: feed.getRenderCapLimit(),
        engineAutoTuneCap: feed.getEngineAutoTuneCap(), backendHeroCap: feed.getEffectiveCap(),
        spawnEvents: 0, mergeEvents: 0, crystallizeEvents: 0, carveEvents: 0,
        pendingElapsedMs: 0, error: null,
      };
    },
    setPerfGuardEnabled: (enabled) => {
      options.perfGuard.updateSettings({ enabled });
      options.perfGuard.resetSamples();
    },
    setConfig: (cfg) => {
      if (cfg.heroCap !== undefined) {
        options.perfGuard.updateSettings({ maxHeroCap: Math.min(3000, Math.max(options.perfGuard.getSettings().minHeroCap, cfg.heroCap)) });
        options.perfGuard.setManualCap(clampHeroDieCap(cfg.heroCap));
      }
      if (cfg.tier1 !== undefined || cfg.tier2 !== undefined) {
        const st = renderer.getStats();
        feed.setTargetCounts?.(cfg.tier1 ?? st.tier1Count, cfg.tier2 ?? st.tier2Count);
      }
      if (cfg.fluidParticles !== undefined) {
        renderer.setFluidParticleCount(cfg.fluidParticles);
      }
      if (cfg.fluidEnabled !== undefined) {
        renderer.setFluidEnabled(cfg.fluidEnabled);
      }
      if (cfg.overflowRate !== undefined && 'setOverflowRate' in feed && typeof feed.setOverflowRate === 'function') {
        feed.setOverflowRate(cfg.overflowRate);
      }
      if (cfg.tier1Visible !== undefined || cfg.tier2Visible !== undefined || cfg.tier3Visible !== undefined) {
        renderer.setTierVisibility(
          cfg.tier1Visible ?? true,
          cfg.tier2Visible ?? true,
          cfg.tier3Visible ?? true,
        );
      }
    },
    triggerNewlySettled: (count = 360) => feed.triggerNewlySettled?.(count),
    triggerCarve: (x = 0, z = 0, radius = 5.5) => feed.triggerCarve?.(x, z, radius),
    spawnFaceMix: (count = 480, faces = mixedFaces) => {
      if (feed instanceof PhysicsDiceFeed) feed.spawnFaceMix(count, faces);
    },
    reshapeMix: (count = 240, faces = reshapeFaces) => {
      if (feed instanceof PhysicsDiceFeed) feed.reshapeMix(count, faces);
    },
    setCamera: (px, py, pz, tx = 0, ty = 1.2, tz = 0) => renderer.setCamera(px, py, pz, tx, ty, tz),
    clearCameraLock: () => renderer.clearCameraLock(),
    setAutoTune: (enabled) => { if (feed instanceof PhysicsDiceFeed) feed.setAutoTune(enabled); },
    resetRoom: () => {
      if (feed instanceof PhysicsDiceFeed) feed.reset();
      renderer.resetRoom();
    },
    setHudVisible,
    measureFrames: (frames = 45, warmup = 15) =>
      new Promise<DiceSpikeBenchmarkRow>((resolve) => {
        benchFrameMs = [];
        benchUploadMs = [];
        benchSubmitMs = [];
        benchCpuMs = [];
        benchGpuMs = [];
        benchWarmupLeft = Math.max(1, warmup);
        benchSamplesLeft = Math.max(5, frames);
        benchMainMs = 0;
        benchUploadBytes = 0;
        benchCollected = 0;
        benchLabel = 'sample';
        benchResolve = resolve;
        benchActive = true;
      }),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(rafId);
      options.perfGuard.detach(feed);
      if (feed instanceof PhysicsDiceFeed) feed.dispose();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
      renderer.dispose();
      root.remove();
    },
  };

  (window as unknown as { __diceSpike?: DiceSpikeHandle }).__diceSpike = handle;
  return handle;
}
