/**
 * Hydra-Only Scaling Test Scene (`?spike=hydra`).
 *
 * Tests pure Hydra-to-Hydra exponential clone cascades with live 2.5D rigid-body
 * colliding dice physics, exact BigNum scaling past 1e100, Uruz toggle (copy ALL
 * to right vs. next to right), rolling odometer, and live FPS/frame telemetry.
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

interface PhysicsDie {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rot: number;
  vrot: number;
  face: number;
  displayFace: number;
  tumbleClock: number;
  size: number;
  settled: boolean;
  tier: number;
  pulseAge: number;
}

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

interface HydraSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  duration: number;
  size: number;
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
  readonly sampleRoll: number;
}

export interface HydraSpikeHandle {
  dispose(): void;
  cast(): Promise<void>;
}

const MAX_PHYSICAL_DICE = 600;
const STATISTICAL_ROLL_LIMIT = 512;

function assetUrl(relPath: string): string {
  const base = import.meta.env.BASE_URL || './';
  const prefix = base.endsWith('/') ? base : `${base}/`;
  return `${prefix}${relPath}`;
}

export async function mountHydraSpikeScene(options: {
  container: HTMLElement;
  onCanvasReady?: (canvas: HTMLCanvasElement) => void;
}): Promise<HydraSpikeHandle> {
  const root = document.createElement('div');
  root.id = 'hydra-spike-root';
  root.style.cssText =
    'position:fixed;inset:0;z-index:1100;background:#0d0b14;display:flex;flex-direction:column;font-family:system-ui,sans-serif;color:#eef2ff;';

  const viewport = document.createElement('div');
  viewport.style.cssText = 'flex:1;min-height:0;position:relative;overflow:hidden;';

  const canvas = document.createElement('canvas');
  canvas.id = 'hydra-spike-canvas';
  canvas.style.cssText = 'width:100%;height:100%;display:block;';
  viewport.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Failed to create 2D context for Hydra spike scene.');

  // Top-left live telemetry HUD
  const telemetry = document.createElement('div');
  telemetry.style.cssText =
    'position:absolute;top:14px;left:14px;background:rgba(14,12,22,0.86);border:1px solid rgba(94,245,155,0.45);border-radius:10px;padding:12px 16px;min-width:270px;backdrop-filter:blur(6px);pointer-events:none;';
  viewport.appendChild(telemetry);

  // Bottom control dock
  const hud = document.createElement('div');
  hud.style.cssText =
    'flex:none;background:#110f1a;border-top:1px solid #3c5948;padding:12px 16px;display:flex;flex-direction:column;gap:10px;';
  root.append(viewport, hud);
  options.container.appendChild(root);
  options.onCanvasReady?.(canvas);

  // Preload painted bone die faces 1..6
  const dieImgs = [1, 2, 3, 4, 5, 6].map((n) => {
    const img = new Image();
    img.src = assetUrl(`assets/ui/bone_die_${n}.png`);
    return img;
  });

  // State
  let hydraCount = 5;
  let dieFaces = 6;
  let uruzEnabled = false;
  let speedScale = 1; // 1 = readable slow-mo default; 0.5 = extra slow; 2 = fast
  let castSeed = 101;
  let casting = false;
  let disposed = false;
  let totalDiceOdometer: BigNum = BIG_ZERO;
  let totalClonesOdometer: BigNum = BIG_ZERO;
  let lastWaves: HydraSlotWave[] = [];

  const dice: PhysicsDie[] = [];
  const callouts: FloatingLabel[] = [];
  const shockwaves: HydraShockwave[] = [];
  const sparks: HydraSpark[] = [];
  const beams: HydraBeam[] = [];

  // FPS tracking
  let fps = 60;
  let frameMs = 16.6;
  let fpsAccum = 0;
  let fpsFrames = 0;

  // Build controls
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

  const updateSlotStrip = () => {
    countLabel.textContent = `Hydras: ${hydraCount} (d${dieFaces})`;
    slotStrip.replaceChildren();
    for (let i = 0; i < hydraCount; i += 1) {
      const wave = lastWaves[i];
      const pill = document.createElement('div');
      pill.style.cssText =
        'background:#192820;border:1px solid #3c8c5e;border-radius:6px;padding:5px 9px;font-size:11px;font-family:monospace;color:#c9ffe0;display:flex;flex-direction:column;align-items:center;min-width:74px;';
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

  const slotStrip = document.createElement('div');
  slotStrip.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;';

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
  uruzToggle.append(uruzInput, 'Uruz (Clone ALL Hydras to right)');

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
      dice.length = 0;
      callouts.length = 0;
      shockwaves.length = 0;
      sparks.length = 0;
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
    shockwaves.push({
      x,
      y,
      age: 0,
      duration: 0.6,
      maxRadius: 68,
      color: '#5ef59b',
    });
    for (let i = 0; i < 18; i += 1) {
      const ang = (i / 18) * Math.PI * 2;
      const spd = 0.1 + (i % 4) * 0.05;
      sparks.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 0.1,
        age: 0,
        duration: 0.55 + (i % 3) * 0.1,
        size: 2.5 + (i % 3) * 1.2,
        color: i % 2 === 0 ? '#5ef59b' : '#c9ffe0',
      });
    }
    if (nextX !== undefined && nextY !== undefined) {
      beams.push({
        x1: x,
        y1: y,
        x2: nextX,
        y2: nextY,
        age: 0,
        duration: 0.52,
        color: '#7cffb2',
      });
    }
  };

  const spawnPhysicalBurst = (count: number, originX: number, originY: number, tier: number, sampleFace: number) => {
    const spawn = Math.min(count, 48);
    for (let i = 0; i < spawn; i += 1) {
      const ang = ((i + 0.5) / Math.max(1, spawn)) * Math.PI * 2 + tier * 0.7;
      const spd = 0.12 + (i % 5) * 0.045;
      const f = Math.max(1, Math.min(6, ((sampleFace + i - 1) % 6) + 1));
      dice.push({
        x: originX + Math.cos(ang) * 0.014,
        y: originY + Math.sin(ang) * 0.01,
        z: 0.09 + (i % 3) * 0.03,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * (spd * 0.55),
        vz: 0.36 + (i % 4) * 0.08,
        rot: ang,
        vrot: i % 2 === 0 ? 12 : -12,
        face: f,
        displayFace: f,
        tumbleClock: 0,
        size: Math.max(14, 24 - Math.min(8, tier)),
        settled: false,
        tier,
        pulseAge: 0.001,
      });
    }
    if (dice.length > MAX_PHYSICAL_DICE) {
      dice.splice(0, dice.length - MAX_PHYSICAL_DICE);
    }
  };

  /**
   * Pure Hydra-only cascade:
   * Slot 0 starts with 1 Hydra. Each Hydra at slot `i` rolls d<faces> and clones
   * that many copies of slot `i+1` (or ALL slots `j > i` when Uruz is enabled!).
   */
  const cast = async (): Promise<void> => {
    if (casting || disposed) return;
    casting = true;
    castBtn.disabled = true;
    castSeed += 1;
    const rng = createRunStreams(castSeed).dice;
    const facesBig = fromNumber(dieFaces);

    // Every slot starts with 1 placed Hydra die
    const slotCounts: BigNum[] = Array.from({ length: hydraCount }, () => BIG_ONE);
    lastWaves = [];
    totalDiceOdometer = fromNumber(hydraCount);
    totalClonesOdometer = BIG_ZERO;
    updateSlotStrip();

    // Throw the initial N Hydra dice left-to-right across the floor
    for (let i = 0; i < hydraCount; i += 1) {
      const fx = hydraCount === 1 ? 0.5 : 0.22 + (i / (hydraCount - 1)) * 0.56;
      dice.push({
        x: fx,
        y: 0.68,
        z: 0.18,
        vx: (0.5 - fx) * 0.06,
        vy: -0.18,
        vz: 0.45,
        rot: i * 0.5,
        vrot: i % 2 === 0 ? 10 : -10,
        face: 1,
        displayFace: 1,
        tumbleClock: 0,
        size: 24,
        settled: false,
        tier: i,
        pulseAge: 0,
      });
    }
    if (dice.length > MAX_PHYSICAL_DICE) {
      dice.splice(0, dice.length - MAX_PHYSICAL_DICE);
    }
    await wait(680);

    for (let i = 0; i < hydraCount; i += 1) {
      if (disposed) return;
      const instances = slotCounts[i];
      const hasTargetRight = i + 1 < hydraCount;
      let clonesSpawned: BigNum = BIG_ZERO;
      let sampleRoll = 1;

      if (hasTargetRight) {
        if (compareBigNum(instances, fromNumber(STATISTICAL_ROLL_LIMIT)) <= 0) {
          const exactN = Math.max(1, Math.round(toNumber(instances)));
          let sum = 0;
          for (let k = 0; k < exactN; k += 1) {
            const r = Math.round(toNumber(rollUniform(rng, facesBig)));
            if (k === 0) sampleRoll = r;
            sum += r;
          }
          clonesSpawned = fromNumber(sum);
        } else {
          const pooled = rollDicePool(facesBig, instances, rng, { exactThreshold: 0 });
          clonesSpawned = floorBigNum(pooled.total);
          sampleRoll = Math.max(1, Math.min(dieFaces, Math.round((dieFaces + 1) * 0.5)));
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
      }

      lastWaves.push({
        slotIndex: i,
        instancesFired: instances,
        clonesSpawned,
        sampleRoll,
      });
      updateSlotStrip();

      const fx = hydraCount === 1 ? 0.5 : 0.22 + (i / (hydraCount - 1)) * 0.56;
      const fy = 0.56 + (i % 2) * 0.06;
      const nextFx = hasTargetRight ? 0.22 + ((i + 1) / (hydraCount - 1)) * 0.56 : undefined;
      const nextFy = hasTargetRight ? 0.56 + ((i + 1) % 2) * 0.06 : undefined;
      spawnCalcVfx(fx, fy, nextFx, nextFy);
      if (hasTargetRight) {
        const visualCount = compareBigNum(clonesSpawned, fromNumber(48)) > 0
          ? 48
          : Math.max(1, Math.round(toNumber(clonesSpawned)));
        spawnPhysicalBurst(visualCount, fx, fy, i + 1, sampleRoll);
      }

      callouts.push({
        text: hasTargetRight
          ? `H${i + 1} → +${formatBigNum(clonesSpawned, 0)}`
          : `H${i + 1} ×${formatBigNum(instances, 0)}`,
        x: fx,
        y: fy - 0.06,
        age: 0,
        duration: 1.55,
        color: '#5ef59b',
      });

      await wait(680);
    }

    casting = false;
    castBtn.disabled = false;
  };

  // Main render + 2.5D rigid-body physics loop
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

    const vw = Math.max(1, viewport.clientWidth);
    const vh = Math.max(1, viewport.clientHeight);
    if (canvas.width !== vw || canvas.height !== vh) {
      canvas.width = vw;
      canvas.height = vh;
    }

    // Physics step (2 substeps)
    const substeps = 2;
    const sdt = dt / substeps;
    const gravity = 2.9;
    for (const d of dice) {
      if (d.pulseAge > 0) {
        d.pulseAge += dt;
        if (d.pulseAge >= 0.4) d.pulseAge = 0;
      }
    }
    for (let s = 0; s < substeps; s += 1) {
      for (const d of dice) {
        if (d.settled) continue;
        d.vz -= gravity * sdt;
        d.x += d.vx * sdt;
        d.y += d.vy * sdt;
        d.z += d.vz * sdt;
        d.rot += d.vrot * sdt;

        if (d.z > 0.015 || d.vx * d.vx + d.vy * d.vy > 0.02) {
          d.tumbleClock += sdt;
          if (d.tumbleClock >= 0.05) {
            d.tumbleClock = 0;
            d.displayFace = (d.displayFace % 6) + 1;
          }
        } else {
          d.displayFace = d.face;
        }

        if (d.z <= 0) {
          d.z = 0;
          if (Math.abs(d.vz) > 0.08) {
            d.vz = -d.vz * 0.45;
            d.vx *= 0.78;
            d.vy *= 0.78;
            d.vrot *= 0.74;
          } else {
            d.vz = 0;
            d.vx *= Math.pow(0.08, sdt);
            d.vy *= Math.pow(0.08, sdt);
            d.vrot *= Math.pow(0.06, sdt);
          }
        }
        if (d.x < 0.06) { d.x = 0.06; d.vx = Math.abs(d.vx) * 0.55; }
        if (d.x > 0.94) { d.x = 0.94; d.vx = -Math.abs(d.vx) * 0.55; }
        if (d.y < 0.28) { d.y = 0.28; d.vy = Math.abs(d.vy) * 0.55; }
        if (d.y > 0.88) { d.y = 0.88; d.vy = -Math.abs(d.vy) * 0.55; }

        if (d.z === 0 && Math.abs(d.vz) < 0.01 && d.vx * d.vx + d.vy * d.vy < 0.0004 && Math.abs(d.vrot) < 0.15) {
          d.settled = true;
          d.vx = 0; d.vy = 0; d.vz = 0; d.vrot = 0;
          d.displayFace = d.face;
        }
      }

      // Elastic die-to-die collisions
      const len = dice.length;
      for (let i = 0; i < len; i += 1) {
        const a = dice[i];
        for (let j = i + 1; j < len; j += 1) {
          const b = dice[j];
          if (a.settled && b.settled) continue;
          if (Math.abs(a.z - b.z) > 0.05) continue;
          const dx = b.x - a.x;
          const dy = (b.y - a.y) * 1.4;
          const minDist = (a.size + b.size) * 0.00046;
          const distSq = dx * dx + dy * dy;
          if (distSq > 1e-8 && distSq < minDist * minDist) {
            const dist = Math.sqrt(distSq);
            const nx = dx / dist;
            const ny = dy / dist;
            const overlap = (minDist - dist) * 0.5;
            a.x -= nx * overlap;
            a.y -= (ny * overlap) / 1.4;
            b.x += nx * overlap;
            b.y += (ny * overlap) / 1.4;
            const rvx = b.vx - a.vx;
            const rvy = (b.vy - a.vy) * 1.4;
            const relN = rvx * nx + rvy * ny;
            if (relN < 0) {
              const jImp = -1.42 * relN * 0.5;
              a.vx -= jImp * nx;
              a.vy -= (jImp * ny) / 1.4;
              b.vx += jImp * nx;
              b.vy += (jImp * ny) / 1.4;
              a.vrot -= jImp * 16;
              b.vrot += jImp * 16;
              a.settled = false;
              b.settled = false;
            }
          }
        }
      }
    }

    for (let i = callouts.length - 1; i >= 0; i -= 1) {
      callouts[i].age += dt;
      if (callouts[i].age >= callouts[i].duration) callouts.splice(i, 1);
    }
    for (let i = shockwaves.length - 1; i >= 0; i -= 1) {
      shockwaves[i].age += dt;
      if (shockwaves[i].age >= shockwaves[i].duration) shockwaves.splice(i, 1);
    }
    for (let i = sparks.length - 1; i >= 0; i -= 1) {
      const sp = sparks[i];
      sp.age += dt;
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.vy += 0.45 * dt;
      if (sp.age >= sp.duration) sparks.splice(i, 1);
    }
    for (let i = beams.length - 1; i >= 0; i -= 1) {
      beams[i].age += dt;
      if (beams[i].age >= beams[i].duration) beams.splice(i, 1);
    }

    // Render background
    const grad = ctx.createRadialGradient(vw * 0.5, vh * 0.48, 24, vw * 0.5, vh * 0.5, Math.max(vw, vh) * 0.72);
    grad.addColorStop(0, '#13241c');
    grad.addColorStop(1, '#09080f');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, vw, vh);

    // Subtle stone grid lines
    ctx.strokeStyle = 'rgba(94, 245, 155, 0.08)';
    ctx.lineWidth = 1;
    for (let gy = 0.3; gy <= 0.9; gy += 0.1) {
      ctx.beginPath();
      ctx.moveTo(0, vh * gy);
      ctx.lineTo(vw, vh * gy);
      ctx.stroke();
    }

    // Draw dice sorted by ground y
    const sorted = dice.slice().sort((a, b) => a.y - b.y);
    for (const d of sorted) {
      const img = dieImgs[(d.displayFace || d.face) - 1];
      if (!img || !img.complete || img.naturalWidth === 0) continue;
      const pulseT = d.pulseAge > 0 ? Math.sin(Math.min(1, d.pulseAge / 0.4) * Math.PI) : 0;
      const px = d.x * vw;
      const groundPy = d.y * vh;
      const py = groundPy - d.z * vh * 0.55 - pulseT * 8;
      const sz = d.size * (vh / 720) * (1 + d.z * 0.5 + pulseT * 0.28);

      ctx.save();
      ctx.translate(px, groundPy + sz * 0.28);
      const sScale = Math.max(0.45, 1 - d.z * 1.4);
      ctx.fillStyle = `rgba(0,0,0,${(0.45 * sScale).toFixed(2)})`;
      ctx.beginPath();
      ctx.ellipse(0, 0, sz * 0.46 * sScale, sz * 0.17 * sScale, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.translate(px, py);
      ctx.shadowColor = 'rgba(74, 245, 138, 0.72)';
      ctx.shadowBlur = 8 + pulseT * 8;
      ctx.rotate(d.rot);
      ctx.drawImage(img, -sz * 0.5, -sz * 0.5, sz, sz);
      ctx.restore();
    }

    // Additive Hydra calculation VFX: shockwave rings, chaining energy beams, and spark bursts
    if (shockwaves.length > 0 || beams.length > 0 || sparks.length > 0) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (const sw of shockwaves) {
        const t = Math.min(1, sw.age / sw.duration);
        const r = sw.maxRadius * (vh / 720) * (0.2 + 0.8 * Math.sqrt(t));
        ctx.globalAlpha = Math.max(0, (1 - t) * 0.9);
        ctx.strokeStyle = sw.color;
        ctx.lineWidth = Math.max(1.5, 5 * (1 - t));
        ctx.beginPath();
        ctx.arc(sw.x * vw, sw.y * vh, r, 0, Math.PI * 2);
        ctx.stroke();
      }
      for (const b of beams) {
        const t = Math.min(1, b.age / b.duration);
        ctx.globalAlpha = Math.max(0, (1 - t) * 0.9);
        ctx.strokeStyle = b.color;
        ctx.lineWidth = Math.max(1.5, 4 * (1 - t));
        const x1 = b.x1 * vw;
        const y1 = b.y1 * vh;
        const x2 = b.x2 * vw;
        const y2 = b.y2 * vh;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.quadraticCurveTo((x1 + x2) * 0.5, Math.min(y1, y2) - 54 * (vh / 720), x2, y2);
        ctx.stroke();
      }
      for (const sp of sparks) {
        const t = Math.min(1, sp.age / sp.duration);
        ctx.globalAlpha = Math.max(0, 1 - t);
        ctx.fillStyle = sp.color;
        ctx.beginPath();
        ctx.arc(sp.x * vw, sp.y * vh, sp.size * (vh / 720) * (1 - t * 0.45), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Floating wave callouts
    ctx.save();
    ctx.textAlign = 'center';
    ctx.font = `700 ${Math.round(vh * 0.036)}px "Bebas Neue", Impact, sans-serif`;
    for (const c of callouts) {
      const t = Math.min(1, c.age / c.duration);
      const alpha = t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3;
      ctx.globalAlpha = Math.max(0, alpha);
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(8, 12, 10, 0.92)';
      const cx = c.x * vw;
      const cy = c.y * vh - t * vh * 0.06;
      ctx.strokeText(c.text, cx, cy);
      ctx.fillStyle = c.color;
      ctx.fillText(c.text, cx, cy);
    }
    ctx.restore();

    telemetry.innerHTML =
      `<div style="font-weight:700;color:#5ef59b;font-size:13px;margin-bottom:4px;">🐍 HYDRA SCALING LAB (?spike=hydra)</div>` +
      `<div style="font-family:monospace;font-size:12px;line-height:1.55;">` +
      `Total Dice Rolled: <strong style="color:#fff;">${formatBigNum(totalDiceOdometer, 0)}</strong><br/>` +
      `Clones Spawned: <strong style="color:#7cffb2;">${formatBigNum(totalClonesOdometer, 0)}</strong><br/>` +
      `Physical Bodies: <strong>${dice.length}</strong> / ${MAX_PHYSICAL_DICE}<br/>` +
      `Perf: <strong>${fps} FPS</strong> (${frameMs.toFixed(1)} ms)` +
      `</div>`;

    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);

  return {
    cast,
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      root.remove();
    },
  };
}
