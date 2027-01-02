/**
 * Hydra-Only Scaling Test Scene (`?spike=hydra`).
 *
 * Drives the REAL 3-tier Three.js WebGPU/WebGL2 + Rapier3D Worker dice engine
 * (ARCHITECTURE.md):
 *   - Tier 1: up to 2,000 live 3D polyhedral hero dice in Rapier3D
 *   - Tier 2: granular heightfield overflow piles
 *   - Tier 3 + Act 3 Fluid: baked dune render target + GPU particle fluid simulation
 *
 * Layered with a lightweight transparent 2D VFX overlay for left-to-right Hydra
 * shockwaves, chaining energy arcs, and floating BigNum wave callouts.
 */
import { createRunStreams } from '../game/core/runStreams.ts';
import {
  BIG_ONE,
  BIG_ZERO,
  addBigNum,
  compareBigNum,
  floorBigNum,
  formatBigNum,
  fromNumber,
  mulBigNum,
  toNumber,
  type BigNum,
} from '../game/core/bigNum.ts';
import { rollDicePool, rollUniform } from '../game/core/diceRoll.ts';
import { DiceRenderer } from './diceRenderer.ts';
import { HERO_DIE_CAP_DEFAULT } from './handoff.ts';
import { PhysicsDiceFeed } from './physicsFeed.ts';

interface FloatingLabel {
  text: string;
  x: number;
  y: number;
  age: number;
  duration: number;
  color: string;
}

interface HydraShockwave {
  x: number;
  y: number;
  age: number;
  duration: number;
  maxRadius: number;
  color: string;
}

interface HydraBeam {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  age: number;
  duration: number;
  color: string;
}

interface HydraSlotWave {
  readonly slotIndex: number;
  readonly instancesFired: BigNum;
  readonly clonesSpawned: BigNum;
}

export interface HydraSpikeHandle {
  dispose(): void;
  cast(): Promise<void>;
}

const STATISTICAL_ROLL_LIMIT = 512;
const FLUID_THRESHOLD = 4_000;

export async function mountHydraSpikeScene(options: {
  container: HTMLElement;
  onCanvasReady?: (canvas: HTMLCanvasElement) => void;
}): Promise<HydraSpikeHandle> {
  const root = document.createElement('div');
  root.id = 'hydra-spike-root';
  root.style.cssText =
    'position:fixed;inset:0;z-index:1100;background:#0b0c12;display:flex;flex-direction:column;font-family:system-ui,sans-serif;color:#eef2ff;';

  const viewport = document.createElement('div');
  viewport.style.cssText = 'flex:1;min-height:0;position:relative;overflow:hidden;';

  // 1. Real 3D Three.js WebGPU/WebGL2 canvas for the 3-tier dice engine
  const glCanvas = document.createElement('canvas');
  glCanvas.id = 'hydra-spike-canvas';
  glCanvas.style.cssText = 'width:100%;height:100%;display:block;';
  viewport.appendChild(glCanvas);

  // 2. Transparent 2D VFX overlay for calculation shockwaves, chaining beams, and floating callouts
  const vfxCanvas = document.createElement('canvas');
  vfxCanvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;';
  viewport.appendChild(vfxCanvas);
  const vfxCtx = vfxCanvas.getContext('2d');

  // Top-left live 3-tier telemetry HUD
  const telemetry = document.createElement('div');
  telemetry.style.cssText =
    'position:absolute;top:14px;left:14px;background:rgba(12,14,22,0.88);border:1px solid rgba(94,245,155,0.45);border-radius:10px;padding:12px 16px;min-width:290px;backdrop-filter:blur(6px);pointer-events:none;';
  viewport.appendChild(telemetry);

  // Bottom control dock
  const hud = document.createElement('div');
  hud.style.cssText =
    'flex:none;background:#110f1a;border-top:1px solid #3c5948;padding:12px 16px;display:flex;flex-direction:column;gap:10px;';
  root.append(viewport, hud);
  options.container.appendChild(root);

  // Initialize REAL Rapier3D Worker Feed + 3-Tier Three.js DiceRenderer (up to 2,000 hero dice + Tier 2/3 + Fluid)
  const feed = new PhysicsDiceFeed({ seed: 20270101, initialTier1: 0, initialTier2: 0 });
  await feed.init();
  feed.setRenderCapLimit(HERO_DIE_CAP_DEFAULT);

  const renderer = await DiceRenderer.create({
    canvas: glCanvas,
    width: viewport.clientWidth || 1280,
    height: viewport.clientHeight || 560,
    preferredBackend: 'auto',
    fluidEnabled: false,
    fluidParticleCount: 40_000,
  });
  options.onCanvasReady?.(glCanvas);

  // State
  let hydraCount = 5;
  let dieFaces = 6;
  let uruzEnabled = false;
  let fluidActive = false;
  let currentDieScale = 1.0;
  let targetDieScale = 1.0;
  let speedScale = 1;
  let castSeed = 101;
  let casting = false;
  let disposed = false;
  let totalDiceOdometer: BigNum = BIG_ZERO;
  let totalClonesOdometer: BigNum = BIG_ZERO;
  let lastWaves: HydraSlotWave[] = [];

  const callouts: FloatingLabel[] = [];
  const shockwaves: HydraShockwave[] = [];
  const beams: HydraBeam[] = [];

  // FPS tracking
  let fps = 60;
  let frameMs = 16.6;
  let fpsAccum = 0;
  let fpsFrames = 0;

  const topRow = document.createElement('div');
  topRow.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:10px;';

  const makeBtn = (label: string, onClick: () => void, accent = false): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText = accent
      ? 'background:#165b36;color:#eafff2;border:1px solid #5ef59b;border-radius:6px;padding:8px 16px;font-weight:700;cursor:pointer;font-size:13px;'
      : 'background:#221e30;color:#ece7ff;border:1px solid #54496e;border-radius:6px;padding:7px 12px;cursor:pointer;font-size:12px;';
    b.addEventListener('click', onClick);
    return b;
  };

  const countLabel = document.createElement('span');
  countLabel.style.cssText = 'font-weight:700;color:#7cffb2;min-width:110px;';

  const slotStrip = document.createElement('div');
  slotStrip.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;';

  const updateSlotStrip = () => {
    countLabel.textContent = `Hydras: ${hydraCount} (d${dieFaces})`;
    slotStrip.replaceChildren();
    for (let i = 0; i < hydraCount; i += 1) {
      const wave = lastWaves[i];
      const pill = document.createElement('div');
      pill.style.cssText =
        'background:#192820;border:1px solid #3c8c5e;border-radius:6px;padding:5px 9px;font-size:11px;font-family:monospace;color:#c9ffe0;display:flex;flex-direction:column;align-items:center;min-width:78px;';
      const title = document.createElement('span');
      title.textContent = `🐍 H${i + 1} d${dieFaces}`;
      title.style.fontWeight = '700';
      const sub = document.createElement('span');
      sub.style.color = '#7cffb2';
      sub.textContent = wave
        ? `×${formatBigNum(wave.instancesFired, 0)} → +${formatBigNum(wave.clonesSpawned, 0)}`
        : 'ready';
      pill.append(title, sub);
      slotStrip.appendChild(pill);
    }
  };

  const castBtn = makeBtn('🐍 CAST HYDRAS', () => {
    void cast();
  }, true);
  castBtn.dataset.testid = 'btn-hydra-cast';

  const uruzToggle = document.createElement('label');
  uruzToggle.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;color:#b8f7d1;';
  const uruzInput = document.createElement('input');
  uruzInput.type = 'checkbox';
  uruzInput.addEventListener('change', () => {
    uruzEnabled = uruzInput.checked;
  });
  uruzToggle.append(uruzInput, 'Uruz (Clone ALL to right)');

  const faceSelect = document.createElement('select');
  faceSelect.style.cssText = 'background:#221e30;color:#ece7ff;border:1px solid #54496e;border-radius:6px;padding:6px 8px;font-size:12px;';
  for (const f of [4, 6, 8, 12, 20]) {
    const opt = document.createElement('option');
    opt.value = String(f);
    opt.textContent = `d${f}`;
    opt.selected = f === dieFaces;
    faceSelect.appendChild(opt);
  }
  faceSelect.addEventListener('change', () => {
    dieFaces = Number(faceSelect.value);
    updateSlotStrip();
  });

  const speedSelect = document.createElement('select');
  speedSelect.style.cssText = 'background:#221e30;color:#ece7ff;border:1px solid #54496e;border-radius:6px;padding:6px 8px;font-size:12px;';
  for (const [val, lbl] of [[0.5, '0.5× Slow'], [1, '1× Readable'], [2, '2× Fast']] as const) {
    const opt = document.createElement('option');
    opt.value = String(val);
    opt.textContent = lbl;
    opt.selected = val === 1;
    speedSelect.appendChild(opt);
  }
  speedSelect.addEventListener('change', () => {
    speedScale = Number(speedSelect.value);
  });

  topRow.append(
    castBtn,
    makeBtn('-1', () => { hydraCount = Math.max(2, hydraCount - 1); lastWaves = []; updateSlotStrip(); }),
    countLabel,
    makeBtn('+1', () => { hydraCount = Math.min(20, hydraCount + 1); lastWaves = []; updateSlotStrip(); }),
    makeBtn('3', () => { hydraCount = 3; lastWaves = []; updateSlotStrip(); }),
    makeBtn('5', () => { hydraCount = 5; lastWaves = []; updateSlotStrip(); }),
    makeBtn('8', () => { hydraCount = 8; lastWaves = []; updateSlotStrip(); }),
    makeBtn('12', () => { hydraCount = 12; lastWaves = []; updateSlotStrip(); }),
    faceSelect,
    speedSelect,
    uruzToggle,
    makeBtn('Clear Floor', () => {
      feed.setTargetCounts(0, 0);
      feed.setOverflowRate(0);
      renderer.resetRoom();
      fluidActive = false;
      currentDieScale = 1.0;
      targetDieScale = 1.0;
      renderer.setDieScaleMultiplier(1.0);
      renderer.setFluidFlowRate(0);
      renderer.setFluidEnabled(false);
      callouts.length = 0;
      shockwaves.length = 0;
      beams.length = 0;
      totalDiceOdometer = BIG_ZERO;
      totalClonesOdometer = BIG_ZERO;
      lastWaves = [];
      updateSlotStrip();
    }),
  );

  hud.append(topRow, slotStrip);
  updateSlotStrip();

  const wait = (ms: number): Promise<void> =>
    new Promise<void>((resolve) => {
      window.setTimeout(resolve, Math.max(40, Math.round(ms / speedScale)));
    });

  const spawnCalcVfx = (x: number, y: number, nextX?: number, nextY?: number) => {
    shockwaves.push({ x, y, age: 0, duration: 0.62, maxRadius: 74, color: '#5ef59b' });
    if (nextX !== undefined && nextY !== undefined) {
      beams.push({ x1: x, y1: y, x2: nextX, y2: nextY, age: 0, duration: 0.55, color: '#7cffb2' });
    }
  };

  /**
   * Pure Hydra-only cascade driving the REAL 3-Tier Rapier3D + Three.js engine:
   * - Tier 1 fills up to 2,000 live 3D polyhedral hero dice
   * - Excess overflows into Tier 2 granular heightfield + Tier 3 baked dune
   * - Past FLUID_THRESHOLD (4,000 dice), automatically transitions into Act 3 GPU Fluid!
   */
  const cast = async (): Promise<void> => {
    if (casting || disposed) return;
    casting = true;
    castBtn.disabled = true;
    castSeed += 1;
    const rng = createRunStreams(castSeed).dice;
    const facesBig = fromNumber(dieFaces);

    const slotCounts: BigNum[] = Array.from({ length: hydraCount }, () => BIG_ONE);
    lastWaves = [];
    totalDiceOdometer = fromNumber(hydraCount);
    totalClonesOdometer = BIG_ZERO;
    updateSlotStrip();

    // Reset scale to full 1.0x hero size at the start of a fresh cast (shrinks naturally as dice multiply!)
    const updateTargetDieScale = (total: BigNum) => {
      // Smooth log curve: <=15 dice -> 1.0x; 200 dice -> ~0.68x; 2,000 dice -> ~0.42x; 50,000+ -> 0.24x grain size!
      const log10Approx = total.exp10 + Math.log10(Math.max(1, total.mantissa));
      if (log10Approx <= 1.2) {
        targetDieScale = 1.0;
      } else {
        const t = Math.min(1, (log10Approx - 1.2) / 3.6);
        targetDieScale = 1.0 - t * 0.74;
      }
    };

    // Drop the initial N polyhedral Hydra dice (STRICTLY matching selected dieFaces, zero false polyhedrals!)
    updateTargetDieScale(totalDiceOdometer);
    feed.spawnWave(hydraCount, dieFaces, 0);
    await wait(620);

    for (let i = 0; i < hydraCount; i += 1) {
      if (disposed) return;
      const instances = slotCounts[i];
      const hasTargetRight = i + 1 < hydraCount;
      let clonesSpawned: BigNum = BIG_ZERO;

      if (hasTargetRight) {
        if (compareBigNum(instances, fromNumber(STATISTICAL_ROLL_LIMIT)) <= 0) {
          const exactN = Math.max(1, Math.round(toNumber(instances)));
          let sum = 0;
          for (let k = 0; k < exactN; k += 1) {
            sum += Math.round(toNumber(rollUniform(rng, facesBig)));
          }
          clonesSpawned = fromNumber(sum);
        } else {
          const pooled = rollDicePool(facesBig, instances, rng, { exactThreshold: 0 });
          clonesSpawned = floorBigNum(pooled.total);
        }

        if (uruzEnabled) {
          for (let j = i + 1; j < hydraCount; j += 1) {
            slotCounts[j] = addBigNum(slotCounts[j], clonesSpawned);
          }
          const targets = hydraCount - 1 - i;
          totalClonesOdometer = addBigNum(totalClonesOdometer, mulBigNum(clonesSpawned, fromNumber(targets)));
          totalDiceOdometer = addBigNum(totalDiceOdometer, mulBigNum(clonesSpawned, fromNumber(targets)));
        } else {
          slotCounts[i + 1] = addBigNum(slotCounts[i + 1], clonesSpawned);
          totalClonesOdometer = addBigNum(totalClonesOdometer, clonesSpawned);
          totalDiceOdometer = addBigNum(totalDiceOdometer, clonesSpawned);
        }

        // Feed ONLY the exact selected dieFaces into the 3-tier engine (zero false polyhedrals!)
        // Never set endless overflowRate — dice only spawn for actual Hydra waves and then settle still!
        const worldX = hydraCount === 1 ? 0 : ((i / (hydraCount - 1)) - 0.5) * 14;
        const spawnNum = compareBigNum(clonesSpawned, fromNumber(150_000)) > 0
          ? 150_000
          : Math.max(1, Math.round(toNumber(clonesSpawned)));
        feed.spawnWave(spawnNum, dieFaces, worldX);
        updateTargetDieScale(totalDiceOdometer);

        // Smoothly transition into the conical sand/fluid dune once total dice cross FLUID_THRESHOLD
        if (!fluidActive && compareBigNum(totalDiceOdometer, fromNumber(FLUID_THRESHOLD)) >= 0) {
          fluidActive = true;
          renderer.setFluidEnabled(true);
        }
        if (fluidActive) {
          renderer.setFluidFlowRate(1.0);
        }
      }

      lastWaves.push({ slotIndex: i, instancesFired: instances, clonesSpawned });
      updateSlotStrip();

      const fx = hydraCount === 1 ? 0.5 : 0.2 + (i / (hydraCount - 1)) * 0.6;
      const fy = 0.52 + (i % 2) * 0.06;
      const nextFx = hasTargetRight ? 0.2 + ((i + 1) / (hydraCount - 1)) * 0.6 : undefined;
      const nextFy = hasTargetRight ? 0.52 + ((i + 1) % 2) * 0.06 : undefined;
      spawnCalcVfx(fx, fy, nextFx, nextFy);

      callouts.push({
        text: hasTargetRight
          ? `H${i + 1} → +${formatBigNum(clonesSpawned, 0)}`
          : `H${i + 1} ×${formatBigNum(instances, 0)}`,
        x: fx,
        y: fy - 0.06,
        age: 0,
        duration: 1.5,
        color: '#5ef59b',
      });

      await wait(680);
    }

    // Decelerate sand/fluid avalanche to complete rest once all Hydra waves have finished!
    renderer.setFluidFlowRate(0);
    casting = false;
    castBtn.disabled = false;
  };

  // Resize observer
  const resize = () => {
    const w = Math.max(1, viewport.clientWidth);
    const h = Math.max(1, viewport.clientHeight);
    renderer.resize(w, h);
    vfxCanvas.width = w;
    vfxCanvas.height = h;
  };
  const ro = new ResizeObserver(resize);
  ro.observe(viewport);
  resize();

  // Main 60+ FPS render loop driving the 3-tier Three.js renderer + lightweight 2D VFX overlay
  let raf = 0;
  let lastTs = performance.now();
  const loop = (now: number) => {
    if (disposed) return;
    const rawDt = Math.max(0.001, (now - lastTs) / 1000);
    const dt = Math.min(0.05, rawDt);
    lastTs = now;

    fpsAccum += rawDt;
    fpsFrames += 1;
    if (fpsAccum >= 0.25) {
      fps = Math.round(fpsFrames / fpsAccum);
      frameMs = (fpsAccum / fpsFrames) * 1000;
      fpsAccum = 0;
      fpsFrames = 0;
    }

    // Smoothly interpolate live 3D die scale down toward targetDieScale as count grows
    if (Math.abs(currentDieScale - targetDieScale) > 0.002) {
      currentDieScale += (targetDieScale - currentDieScale) * Math.min(1, dt * 4.5);
      renderer.setDieScaleMultiplier(currentDieScale);
    }

    const packet = feed.advance(dt);
    const stats = renderer.renderFrame(packet, dt);
    feed.markRendered();

    // Draw lightweight 2D calculation VFX overlay
    if (vfxCtx) {
      const vw = vfxCanvas.width;
      const vh = vfxCanvas.height;
      vfxCtx.clearRect(0, 0, vw, vh);

      for (let i = shockwaves.length - 1; i >= 0; i -= 1) {
        shockwaves[i].age += dt;
        if (shockwaves[i].age >= shockwaves[i].duration) shockwaves.splice(i, 1);
      }
      for (let i = beams.length - 1; i >= 0; i -= 1) {
        beams[i].age += dt;
        if (beams[i].age >= beams[i].duration) beams.splice(i, 1);
      }
      for (let i = callouts.length - 1; i >= 0; i -= 1) {
        callouts[i].age += dt;
        if (callouts[i].age >= callouts[i].duration) callouts.splice(i, 1);
      }

      if (shockwaves.length > 0 || beams.length > 0) {
        vfxCtx.save();
        vfxCtx.globalCompositeOperation = 'lighter';
        for (const sw of shockwaves) {
          const t = Math.min(1, sw.age / sw.duration);
          const r = sw.maxRadius * (vh / 720) * (0.2 + 0.8 * Math.sqrt(t));
          vfxCtx.globalAlpha = Math.max(0, (1 - t) * 0.9);
          vfxCtx.strokeStyle = sw.color;
          vfxCtx.lineWidth = Math.max(1.5, 5 * (1 - t));
          vfxCtx.beginPath();
          vfxCtx.arc(sw.x * vw, sw.y * vh, r, 0, Math.PI * 2);
          vfxCtx.stroke();
        }
        for (const b of beams) {
          const t = Math.min(1, b.age / b.duration);
          vfxCtx.globalAlpha = Math.max(0, (1 - t) * 0.9);
          vfxCtx.strokeStyle = b.color;
          vfxCtx.lineWidth = Math.max(1.5, 4 * (1 - t));
          const x1 = b.x1 * vw;
          const y1 = b.y1 * vh;
          const x2 = b.x2 * vw;
          const y2 = b.y2 * vh;
          vfxCtx.beginPath();
          vfxCtx.moveTo(x1, y1);
          vfxCtx.quadraticCurveTo((x1 + x2) * 0.5, Math.min(y1, y2) - 54 * (vh / 720), x2, y2);
          vfxCtx.stroke();
        }
        vfxCtx.restore();
      }

      if (callouts.length > 0) {
        vfxCtx.save();
        vfxCtx.textAlign = 'center';
        vfxCtx.font = `700 ${Math.round(vh * 0.036)}px "Bebas Neue", Impact, sans-serif`;
        for (const c of callouts) {
          const t = Math.min(1, c.age / c.duration);
          const alpha = t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3;
          vfxCtx.globalAlpha = Math.max(0, alpha);
          vfxCtx.lineWidth = 3;
          vfxCtx.strokeStyle = 'rgba(8, 12, 10, 0.92)';
          const cx = c.x * vw;
          const cy = c.y * vh - t * vh * 0.06;
          vfxCtx.strokeText(c.text, cx, cy);
          vfxCtx.fillStyle = c.color;
          vfxCtx.fillText(c.text, cx, cy);
        }
        vfxCtx.restore();
      }
    }

    const t1 = stats.tier1Count;
    const t2 = stats.tier2Count;
    const t3 = stats.bakedCount;
    const fluidLabel = fluidActive ? `ACTIVE (${stats.fluidParticles.toLocaleString()} pts)` : 'Standby (<4k)';
    telemetry.innerHTML =
      `<div style="font-weight:700;color:#5ef59b;font-size:13px;margin-bottom:4px;">🐍 3-TIER HYDRA ENGINE (${renderer.getBackend().toUpperCase()})</div>` +
      `<div style="font-family:monospace;font-size:11.5px;line-height:1.55;">` +
      `Total Dice Rolled: <strong style="color:#fff;">${formatBigNum(totalDiceOdometer, 0)}</strong><br/>` +
      `Clones Spawned: <strong style="color:#7cffb2;">${formatBigNum(totalClonesOdometer, 0)}</strong><br/>` +
      `Tier 1 Hero (3D): <strong>${t1}</strong> / ${HERO_DIE_CAP_DEFAULT}<br/>` +
      `Tier 2 Granular: <strong>${t2.toLocaleString()}</strong> · T3 Baked: <strong>${t3.toLocaleString()}</strong><br/>` +
      `Tier 3 Fluid: <strong style="color:${fluidActive ? '#5ef59b' : '#9aa8bf'};">${fluidLabel}</strong><br/>` +
      `Draw Calls: <strong>${stats.drawCalls}</strong> · <strong>${fps} FPS</strong> (${frameMs.toFixed(1)} ms)` +
      `</div>`;

    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);

  return {
    cast,
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      feed.dispose();
      renderer.dispose();
      root.remove();
    },
  };
}
