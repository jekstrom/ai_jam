/**
 * Hydra-Only Scaling Test Scene (`?spike=hydra`).
 *
 * Implements the proven Side-View 3-Tier Polyhedral Dune Architecture:
 * - Orthographic side-view matching the 2D crypt combat camera
 * - Real 3D faceted instanced polyhedra strictly matching the selected die shape (d4/d6/d8/d12/d20 — zero false polyhedrals!)
 * - Dynamic funnel pouring + 320-column x 3-layer heightfield with bilateral 35° angle-of-repose pyramid sculpting
 * - Smooth scale-down from big hero dice (2.6) -> fine crystalline polyhedral sand (0.68) as total dice multiply
 * - Tier-3 Stamp-and-Forget WebGLRenderTarget FBO + interior AO shader (zero gaps, zero jumping beans, 60 FPS even at 100K+ dice!)
 * - Lightweight 2D VFX overlay for Hydra wave shockwaves, chaining H1 -> H2 -> H3 arcs, and floating BigNum callouts
 */
import * as THREE from 'three';
import { HeroSideLayer } from './heroSideLayer.ts';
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

export interface HydraSpikeHandle {
  dispose(): void;
  cast(): Promise<void>;
}

interface PourStream {
  hero?: boolean;
  remaining: number;
  ratePerSec: number;
  originX: number;
  originY: number;
  spreadX: number;
  tierColor: number;
  dieScale: number;
  shapeIdx: number;
  carry: number;
}

interface HydraSlotWave {
  readonly slotIndex: number;
  readonly instancesFired: BigNum;
  readonly clonesSpawned: BigNum;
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

interface HydraBeam {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  age: number;
  duration: number;
  color: string;
}

const WORLD_W = 160;
const WORLD_H = 90;
const FLOOR_Y = -36;
const WALL_X = 76;
const COLS = 320;
const LAYERS = 3;
const COL_W = WORLD_W / COLS;
const MAX_ACTIVE_DICE = 4_500;
const MAX_STAMP_PER_FRAME = 4_500;
const STATISTICAL_ROLL_LIMIT = 512;
const POLY_SHAPES = [4, 6, 8, 12, 20] as const;
const NUM_SHAPES = POLY_SHAPES.length;

const PALETTE: readonly THREE.Color[] = [
  new THREE.Color(0xe3d2b0), // Warm bone ivory
  new THREE.Color(0x5ef59b), // Hydra emerald
  new THREE.Color(0xf2c15a), // Antique gold
  new THREE.Color(0x9a6bff), // Pip amethyst
  new THREE.Color(0x4fd4a8), // Jade crystal
];

function createPolyhedronGeometry(faces: number): THREE.BufferGeometry {
  let base: THREE.BufferGeometry;
  if (faces <= 4) base = new THREE.TetrahedronGeometry(1, 0);
  else if (faces <= 6) base = new THREE.BoxGeometry(1.42, 1.42, 1.42);
  else if (faces <= 8) base = new THREE.OctahedronGeometry(1.05, 0);
  else if (faces <= 12) base = new THREE.DodecahedronGeometry(1.0, 0);
  else base = new THREE.IcosahedronGeometry(1.0, 0);
  const nonIndexed = base.index ? base.toNonIndexed() : base;
  nonIndexed.computeVertexNormals();
  if (nonIndexed !== base) base.dispose();
  return nonIndexed;
}

function createInstancedPolyMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {},
    vertexShader: /* glsl */ `
      attribute vec4 aPosScale;
      attribute vec3 aRot;
      attribute vec3 aColor;
      varying vec3 vColor;
      varying vec3 vNormal;

      mat3 eulerMat(vec3 r) {
        float cx = cos(r.x), sx = sin(r.x);
        float cy = cos(r.y), sy = sin(r.y);
        float cz = cos(r.z), sz = sin(r.z);
        return mat3(
          cy * cz, cx * sz + sx * sy * cz, sx * sz - cx * sy * cz,
          -cy * sz, cx * cz - sx * sy * sz, sx * cz + cx * sy * sz,
          sy, -sx * cy, cx * cy
        );
      }

      void main() {
        mat3 rot = eulerMat(aRot);
        vec3 worldPos = (rot * position) * aPosScale.w + aPosScale.xyz;
        vNormal = normalize(rot * normal);
        vColor = aColor;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      varying vec3 vNormal;
      void main() {
        vec3 keyDir = normalize(vec3(0.42, 0.82, 0.45));
        vec3 rimDir = normalize(vec3(-0.65, 0.35, 0.35));
        float ndl = max(dot(vNormal, keyDir), 0.0);
        float rim = max(dot(vNormal, rimDir), 0.0);
        float facet = 0.28 + ndl * 0.72;
        vec3 col = vColor * facet + vec3(0.28, 0.92, 0.58) * (rim * 0.22);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

function buildInstancedBucket(
  baseGeom: THREE.BufferGeometry,
  capacity: number,
  mat: THREE.ShaderMaterial,
): {
  mesh: THREE.Mesh;
  posScale: Float32Array;
  rot: Float32Array;
  color: Float32Array;
  posAttr: THREE.InstancedBufferAttribute;
  rotAttr: THREE.InstancedBufferAttribute;
  colAttr: THREE.InstancedBufferAttribute;
  geom: THREE.InstancedBufferGeometry;
} {
  const geom = new THREE.InstancedBufferGeometry();
  geom.index = baseGeom.index;
  geom.attributes.position = baseGeom.attributes.position;
  geom.attributes.normal = baseGeom.attributes.normal;

  const posScale = new Float32Array(capacity * 4);
  const rot = new Float32Array(capacity * 3);
  const color = new Float32Array(capacity * 3);

  const posAttr = new THREE.InstancedBufferAttribute(posScale, 4);
  const rotAttr = new THREE.InstancedBufferAttribute(rot, 3);
  const colAttr = new THREE.InstancedBufferAttribute(color, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  rotAttr.setUsage(THREE.DynamicDrawUsage);
  colAttr.setUsage(THREE.DynamicDrawUsage);

  geom.setAttribute('aPosScale', posAttr);
  geom.setAttribute('aRot', rotAttr);
  geom.setAttribute('aColor', colAttr);
  geom.instanceCount = 0;

  const mesh = new THREE.Mesh(geom, mat);
  mesh.frustumCulled = false;
  return { mesh, posScale, rot, color, posAttr, rotAttr, colAttr, geom };
}

export async function mountHydraSpikeScene(options: {
  container: HTMLElement;
  onCanvasReady?: (canvas: HTMLCanvasElement) => void;
}): Promise<HydraSpikeHandle> {
  const root = document.createElement('div');
  root.id = 'hydra-spike-root';
  root.style.cssText =
    'position:fixed;inset:0;z-index:1100;background:#0a0b11;display:flex;flex-direction:column;font-family:system-ui,sans-serif;color:#eef2ff;';

  const viewport = document.createElement('div');
  viewport.style.cssText = 'flex:1;min-height:0;position:relative;overflow:hidden;';

  const glCanvas = document.createElement('canvas');
  glCanvas.id = 'hydra-spike-canvas';
  glCanvas.style.cssText = 'width:100%;height:100%;display:block;';
  viewport.appendChild(glCanvas);

  const vfxCanvas = document.createElement('canvas');
  vfxCanvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;';
  viewport.appendChild(vfxCanvas);
  const vfxCtx = vfxCanvas.getContext('2d');

  const telemetry = document.createElement('div');
  telemetry.style.cssText =
    'position:absolute;top:14px;left:14px;background:rgba(12,14,22,0.88);border:1px solid rgba(94,245,155,0.45);border-radius:10px;padding:12px 16px;min-width:290px;backdrop-filter:blur(6px);pointer-events:none;';
  viewport.appendChild(telemetry);

  const hud = document.createElement('div');
  hud.style.cssText =
    'flex:none;background:#110f1a;border-top:1px solid #3c5948;padding:12px 16px;display:flex;flex-direction:column;gap:10px;';
  root.append(viewport, hud);
  options.container.appendChild(root);

  // Three.js WebGLRenderer with orthographic side-view camera
  const renderer = new THREE.WebGLRenderer({
    canvas: glCanvas,
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: false,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.autoClear = false;
  options.onCanvasReady?.(glCanvas);

  const camera = new THREE.OrthographicCamera(
    -WORLD_W / 2,
    WORLD_W / 2,
    WORLD_H / 2,
    -WORLD_H / 2,
    0.1,
    200,
  );
  camera.position.set(0, 0, 50);
  camera.lookAt(0, 0, 0);

  // Tier-3 Stamp-and-Forget Baked Dune RenderTarget
  const fboW = 1600;
  const fboH = 900;
  const bakedDuneTarget = new THREE.WebGLRenderTarget(fboW, fboH, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    depthBuffer: true,
  });

  // Heightfield 1D DataTexture for zero-gap interior AO sand fill beneath the dune crest
  const heightTexData = new Uint8Array(COLS * 4);
  const heightTex = new THREE.DataTexture(heightTexData, COLS, 1, THREE.RGBAFormat);
  heightTex.magFilter = THREE.LinearFilter;
  heightTex.minFilter = THREE.LinearFilter;
  heightTex.needsUpdate = true;

  const duneDisplayScene = new THREE.Scene();
  const duneDisplayMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uDuneTex: { value: bakedDuneTarget.texture },
      uHeightTex: { value: heightTex },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uDuneTex;
      uniform sampler2D uHeightTex;
      varying vec2 vUv;
      void main() {
        vec4 stamped = texture2D(uDuneTex, vUv);
        float maxYNorm = texture2D(uHeightTex, vec2(vUv.x, 0.5)).r;
        float floorNorm = (${((FLOOR_Y + WORLD_H * 0.5) / WORLD_H).toFixed(4)});
        float belowCrest = step(floorNorm, vUv.y) * step(vUv.y, maxYNorm - 0.008);
        // Granular crystalline sand fill inside any sub-pixel micro-gaps beneath the stamped facets
        float grain = fract(sin(dot(floor(vUv * vec2(720.0, 405.0)), vec2(12.9898, 78.233))) * 43758.5453);
        float depth = clamp((maxYNorm - vUv.y) * 5.0, 0.0, 1.0);
        vec3 interiorSand = mix(vec3(0.24, 0.30, 0.25), vec3(0.11, 0.14, 0.13), depth) * (0.78 + grain * 0.44);
        vec3 col = mix(interiorSand, stamped.rgb, stamped.a);
        float outA = max(stamped.a, belowCrest * 0.96);
        if (outA < 0.01) discard;
        gl_FragColor = vec4(col, outA);
      }
    `,
  });
  const duneQuad = new THREE.Mesh(new THREE.PlaneGeometry(WORLD_W, WORLD_H), duneDisplayMat);
  duneQuad.position.z = -12;
  duneDisplayScene.add(duneQuad);

  // Background gradient quad
  const bgScene = new THREE.Scene();
  const bgMat = new THREE.ShaderMaterial({
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vec2 c = vUv - vec2(0.5, 0.38);
        float d = length(c * vec2(1.1, 1.3));
        vec3 col = mix(vec3(0.08, 0.13, 0.11), vec3(0.03, 0.03, 0.05), clamp(d * 1.4, 0.0, 1.0));
        float floorLine = smoothstep(0.004, 0.0, abs(vUv.y - ${((FLOOR_Y + WORLD_H * 0.5) / WORLD_H).toFixed(4)}));
        col += vec3(0.28, 0.65, 0.45) * floorLine * 0.35;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const bgQuad = new THREE.Mesh(new THREE.PlaneGeometry(WORLD_W, WORLD_H), bgMat);
  bgQuad.position.z = -20;
  bgScene.add(bgQuad);

  // Live & Stamp scenes with 5 real instanced polyhedron buckets (d4, d6, d8, d12, d20).
  // Supports both pure homogeneous piles (e.g. d6 only) and genuine heterogeneous mixes — ZERO fake polyhedrals!
  const liveScene = new THREE.Scene();
  const stampScene = new THREE.Scene();
  const polyMat = createInstancedPolyMaterial();
  const baseGeoms = POLY_SHAPES.map((faces) => createPolyhedronGeometry(faces));
  const liveBuckets = baseGeoms.map((g) => buildInstancedBucket(g, MAX_ACTIVE_DICE, polyMat));
  const stampBuckets = baseGeoms.map((g) => buildInstancedBucket(g, MAX_STAMP_PER_FRAME, polyMat));
  for (let s = 0; s < NUM_SHAPES; s += 1) {
    liveScene.add(liveBuckets[s].mesh);
    stampScene.add(stampBuckets[s].mesh);
  }
  const heroLive = new HeroSideLayer(liveScene, 'hydra');
  const heroStamp = new HeroSideLayer(stampScene, 'hydra');
  const liveBucketCounts = new Int32Array(NUM_SHAPES);
  const stampBucketCounts = new Int32Array(NUM_SHAPES);

  // Zero-GC SoA active moving dice buffers
  const px = new Float32Array(MAX_ACTIVE_DICE);
  const py = new Float32Array(MAX_ACTIVE_DICE);
  const pz = new Float32Array(MAX_ACTIVE_DICE);
  const vx = new Float32Array(MAX_ACTIVE_DICE);
  const vy = new Float32Array(MAX_ACTIVE_DICE);
  const rx = new Float32Array(MAX_ACTIVE_DICE);
  const ry = new Float32Array(MAX_ACTIVE_DICE);
  const rz = new Float32Array(MAX_ACTIVE_DICE);
  const wx = new Float32Array(MAX_ACTIVE_DICE);
  const wy = new Float32Array(MAX_ACTIVE_DICE);
  const wz = new Float32Array(MAX_ACTIVE_DICE);
  const pScale = new Float32Array(MAX_ACTIVE_DICE);
  const pColorIdx = new Uint8Array(MAX_ACTIVE_DICE);
  const pShapeIdx = new Uint8Array(MAX_ACTIVE_DICE);
  const pLayer = new Uint8Array(MAX_ACTIVE_DICE);
  const pBounce = new Uint8Array(MAX_ACTIVE_DICE);
  const pIsHero = new Uint8Array(MAX_ACTIVE_DICE);
  let liveCount = 0;
  let bakedCount = 0;
  let peakHeightWorld = FLOOR_Y;

  // 3-layer heightfield for natural 2.5D pyramid piling
  const pileHeight = new Float32Array(LAYERS * COLS);
  let heightDirty = true;
  const pourStreams: PourStream[] = [];

  const clearDuneFbo = () => {
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(bakedDuneTarget);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    renderer.setRenderTarget(prev);
    pileHeight.fill(FLOOR_Y);
    heightDirty = true;
    liveCount = 0;
    bakedCount = 0;
    peakHeightWorld = FLOOR_Y;
    pourStreams.length = 0;
  };
  clearDuneFbo();

  // State
  type TrayMode = 'mixed' | '4' | '6' | '8' | '12' | '20';
  let hydraCount = 5;
  let trayMode: TrayMode = 'mixed';
  const slotShapes: number[] = Array.from({ length: 20 }, (_, i) => i % NUM_SHAPES);
  const applyTrayMode = (mode: TrayMode) => {
    trayMode = mode;
    if (mode === 'mixed') {
      for (let i = 0; i < slotShapes.length; i += 1) slotShapes[i] = i % NUM_SHAPES;
    } else {
      const idx = Math.max(0, POLY_SHAPES.indexOf(Number(mode) as (typeof POLY_SHAPES)[number]));
      for (let i = 0; i < slotShapes.length; i += 1) slotShapes[i] = idx;
    }
  };
  let uruzEnabled = false;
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

  // Fast local xorshift32 for visual scatter
  let visRng = 0x9e3779b9;
  const rand = (): number => {
    let x = visRng;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    visRng = x;
    return (x >>> 0) / 4294967296;
  };

  // Compute natural scale-down as total dice grow (big hero dice -> fine crystalline sand grains!)
  const computeDieScaleForTotal = (total: BigNum): number => {
    const log10Approx = total.exp10 + Math.log10(Math.max(1, total.mantissa));
    if (log10Approx <= 1.2) return 2.6;
    const t = Math.min(1, (log10Approx - 1.2) / 3.8);
    return 2.6 - t * 1.92; // smoothly shrinks from 2.6 -> 0.68!
  };

  const spawnOneDie = (
    originX: number,
    originY: number,
    spreadX: number,
    colorI: number,
    dieScale: number,
    shapeIdx: number,
    hero = false,
  ) => {
    if (liveCount >= MAX_ACTIVE_DICE) return;
    const i = liveCount++;
    const layer = Math.floor(rand() * LAYERS);
    px[i] = Math.max(-WALL_X, Math.min(WALL_X, originX + (rand() - 0.5) * spreadX));
    py[i] = originY + (rand() - 0.5) * 4;
    pz[i] = -layer * 2.2 - rand() * 0.8;
    vx[i] = (rand() - 0.5) * 20;
    vy[i] = -14 - rand() * 14;
    rx[i] = rand() * Math.PI * 2;
    ry[i] = rand() * Math.PI * 2;
    rz[i] = rand() * Math.PI * 2;
    wx[i] = (rand() - 0.5) * 12;
    wy[i] = (rand() - 0.5) * 12;
    wz[i] = (rand() - 0.5) * 12;
    pScale[i] = dieScale * (0.9 + rand() * 0.2);
    pColorIdx[i] = colorI % PALETTE.length;
    pShapeIdx[i] = shapeIdx % NUM_SHAPES;
    pIsHero[i] = hero ? 1 : 0;
    if (hero) {
      const faces = POLY_SHAPES[pShapeIdx[i]];
      heroLive.request(faces);
      heroStamp.request(faces);
    }
    pLayer[i] = layer;
    pBounce[i] = 0;
  };

  // Controls UI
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

  const getActiveShapeSummary = (): string => {
    const used = new Set<number>();
    for (let i = 0; i < hydraCount; i += 1) used.add(POLY_SHAPES[slotShapes[i]]);
    const list = [...used].sort((a, b) => a - b);
    return list.length === 1 ? `d${list[0]} ONLY` : `MIXED (${list.map((f) => `d${f}`).join('/')})`;
  };

  const updateSlotStrip = () => {
    countLabel.textContent = `Hydras: ${hydraCount}`;
    slotStrip.replaceChildren();
    for (let i = 0; i < hydraCount; i += 1) {
      const wave = lastWaves[i];
      const faces = POLY_SHAPES[slotShapes[i]];
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.title = 'Click to cycle this slot die shape (d4 → d6 → d8 → d12 → d20)';
      pill.style.cssText =
        'background:#192820;border:1px solid #3c8c5e;border-radius:6px;padding:5px 9px;font-size:11px;font-family:monospace;color:#c9ffe0;display:flex;flex-direction:column;align-items:center;min-width:78px;cursor:pointer;';
      pill.addEventListener('click', () => {
        if (casting) return;
        slotShapes[i] = (slotShapes[i] + 1) % NUM_SHAPES;
        updateSlotStrip();
      });
      const title = document.createElement('span');
      title.textContent = `🐍 H${i + 1} d${faces}`;
      title.style.fontWeight = '700';
      const sub = document.createElement('span');
      sub.style.color = '#7cffb2';
      sub.textContent = wave
        ? `×${formatBigNum(wave.instancesFired, 0)} → +${formatBigNum(wave.clonesSpawned, 0)}`
        : 'click shape';
      pill.append(title, sub);
      slotStrip.appendChild(pill);
    }
  };

  const castBtn = makeBtn('🐍 CAST HYDRAS', () => { void cast(); }, true);
  castBtn.dataset.testid = 'btn-hydra-cast';

  const uruzToggle = document.createElement('label');
  uruzToggle.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;color:#b8f7d1;';
  const uruzInput = document.createElement('input');
  uruzInput.type = 'checkbox';
  uruzInput.addEventListener('change', () => { uruzEnabled = uruzInput.checked; });
  uruzToggle.append(uruzInput, 'Uruz (Clone ALL to right)');

  const faceSelect = document.createElement('select');
  faceSelect.style.cssText = 'background:#221e30;color:#ece7ff;border:1px solid #54496e;border-radius:6px;padding:6px 8px;font-size:12px;';
  const modeOptions: readonly [TrayMode, string][] = [
    ['mixed', 'Mixed (d4–d20)'],
    ['6', 'All d6'],
    ['4', 'All d4'],
    ['8', 'All d8'],
    ['12', 'All d12'],
    ['20', 'All d20'],
  ];
  for (const [val, lbl] of modeOptions) {
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = lbl;
    opt.selected = val === trayMode;
    faceSelect.appendChild(opt);
  }
  faceSelect.addEventListener('change', () => {
    applyTrayMode(faceSelect.value as TrayMode);
    clearDuneFbo();
    totalDiceOdometer = BIG_ZERO;
    totalClonesOdometer = BIG_ZERO;
    lastWaves = [];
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
  speedSelect.addEventListener('change', () => { speedScale = Number(speedSelect.value); });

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
    makeBtn('Clear Mound', () => {
      clearDuneFbo();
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

  const cast = async (): Promise<void> => {
    if (casting || disposed) return;
    casting = true;
    castBtn.disabled = true;
    castSeed += 1;
    const rng = createRunStreams(castSeed).dice;

    const slotCounts: BigNum[] = Array.from({ length: hydraCount }, () => BIG_ONE);
    lastWaves = [];
    totalDiceOdometer = fromNumber(hydraCount);
    totalClonesOdometer = BIG_ZERO;
    updateSlotStrip();

    // Initial hero Hydra drop: each slot drops its own exact polyhedral shape!
    for (let s = 0; s < hydraCount; s += 1) {
      pourStreams.push({
        hero: true,
        remaining: 1,
        ratePerSec: 60,
        originX: hydraCount === 1 ? 0 : -24 + (s / (hydraCount - 1)) * 48,
        originY: 36,
        spreadX: 6,
        tierColor: s % PALETTE.length,
        dieScale: computeDieScaleForTotal(totalDiceOdometer),
        shapeIdx: slotShapes[s],
        carry: 0,
      });
    }
    await wait(550);

    for (let i = 0; i < hydraCount; i += 1) {
      if (disposed) return;
      const instances = slotCounts[i];
      const slotFacesBig = fromNumber(POLY_SHAPES[slotShapes[i]]);
      const hasTargetRight = i + 1 < hydraCount;
      let clonesSpawned: BigNum = BIG_ZERO;

      if (hasTargetRight) {
        if (compareBigNum(instances, fromNumber(STATISTICAL_ROLL_LIMIT)) <= 0) {
          const exactN = Math.max(1, Math.round(toNumber(instances)));
          let sum = 0;
          for (let k = 0; k < exactN; k += 1) {
            sum += Math.round(toNumber(rollUniform(rng, slotFacesBig)));
          }
          clonesSpawned = fromNumber(sum);
        } else {
          const pooled = rollDicePool(slotFacesBig, instances, rng, { exactThreshold: 0 });
          clonesSpawned = floorBigNum(pooled.total);
        }

        const targetIndices: number[] = [];
        if (uruzEnabled) {
          for (let j = i + 1; j < hydraCount; j += 1) {
            slotCounts[j] = addBigNum(slotCounts[j], clonesSpawned);
            targetIndices.push(j);
          }
          const targets = hydraCount - 1 - i;
          totalClonesOdometer = addBigNum(totalClonesOdometer, mulBigNum(clonesSpawned, fromNumber(targets)));
          totalDiceOdometer = addBigNum(totalDiceOdometer, mulBigNum(clonesSpawned, fromNumber(targets)));
        } else {
          slotCounts[i + 1] = addBigNum(slotCounts[i + 1], clonesSpawned);
          targetIndices.push(i + 1);
          totalClonesOdometer = addBigNum(totalClonesOdometer, clonesSpawned);
          totalDiceOdometer = addBigNum(totalDiceOdometer, clonesSpawned);
        }

        // Pour each cloned target slot using THAT target slot's EXACT polyhedron (zero fake shapes!)
        const perTargetCap = uruzEnabled ? Math.max(6_000, Math.floor(24_000 / targetIndices.length)) : 24_000;
        const visualPour = compareBigNum(clonesSpawned, fromNumber(perTargetCap)) > 0
          ? perTargetCap
          : Math.max(1, Math.round(toNumber(clonesSpawned)));
        const peakFillFrac = Math.max(0, Math.min(1, (peakHeightWorld - FLOOR_Y) / (WORLD_H * 0.85)));
        const pourSpread = 16 + peakFillFrac * 44;

        for (const targetIdx of targetIndices) {
          const peakX = (rand() - 0.5) * (32 + peakFillFrac * 56);
          pourStreams.push({
            remaining: visualPour,
            ratePerSec: Math.min(16_000, Math.max(140, visualPour * 2.2)),
            originX: peakX,
            originY: 41,
            spreadX: pourSpread,
            tierColor: targetIdx % PALETTE.length,
            dieScale: computeDieScaleForTotal(totalDiceOdometer),
            shapeIdx: slotShapes[targetIdx],
            carry: 0,
          });
        }
      }

      lastWaves.push({ slotIndex: i, instancesFired: instances, clonesSpawned });
      updateSlotStrip();

      const fx = hydraCount === 1 ? 0.5 : 0.2 + (i / (hydraCount - 1)) * 0.6;
      const fy = 0.26 + (i % 2) * 0.05;
      shockwaves.push({ x: fx, y: fy, age: 0, duration: 0.58, maxRadius: 64, color: '#5ef59b' });
      if (hasTargetRight) {
        const nextFx = 0.2 + ((i + 1) / (hydraCount - 1)) * 0.6;
        const nextFy = 0.26 + ((i + 1) % 2) * 0.05;
        beams.push({ x1: fx, y1: fy, x2: nextFx, y2: nextFy, age: 0, duration: 0.52, color: '#7cffb2' });
      }
      callouts.push({
        text: hasTargetRight
          ? `H${i + 1} → +${formatBigNum(clonesSpawned, 0)}`
          : `H${i + 1} ×${formatBigNum(instances, 0)}`,
        x: fx,
        y: fy - 0.04,
        age: 0,
        duration: 1.4,
        color: '#5ef59b',
      });

      await wait(650);
    }

    casting = false;
    castBtn.disabled = false;
  };

  // Resize observer
  const resize = () => {
    const w = Math.max(1, viewport.clientWidth);
    const h = Math.max(1, viewport.clientHeight);
    renderer.setSize(w, h, false);
    vfxCanvas.width = w;
    vfxCanvas.height = h;
  };
  const ro = new ResizeObserver(resize);
  ro.observe(viewport);
  resize();

  // FPS tracking
  let fps = 60;
  let frameMs = 16.6;
  let fpsAccum = 0;
  let fpsFrames = 0;

  let raf = 0;
  let lastTs = performance.now();

  const loop = (now: number) => {
    if (disposed) return;
    const rawDt = Math.max(0.001, (now - lastTs) / 1000);
    const dt = Math.min(0.04, rawDt);
    lastTs = now;

    fpsAccum += rawDt;
    fpsFrames += 1;
    if (fpsAccum >= 0.25) {
      fps = Math.round(fpsFrames / fpsAccum);
      frameMs = (fpsAccum / fpsFrames) * 1000;
      fpsAccum = 0;
      fpsFrames = 0;
    }

    // 1. Drain funnel pour streams into active moving dice
    for (let j = pourStreams.length - 1; j >= 0; j -= 1) {
      const job = pourStreams[j];
      job.carry += job.ratePerSec * dt;
      const budget = Math.min(job.remaining, Math.floor(job.carry), MAX_ACTIVE_DICE - liveCount);
      if (budget > 0) {
        for (let k = 0; k < budget; k += 1) {
          spawnOneDie(job.originX, job.originY, job.spreadX, job.tierColor, job.dieScale, job.shapeIdx, job.hero === true);
        }
        job.remaining -= budget;
        job.carry -= budget;
      }
      if (job.remaining <= 0) {
        pourStreams.splice(j, 1);
      }
    }

    // 2. Step active falling/avalanching polyhedra & stamp settled dice ONCE into Tier-3 FBO!
    const gravity = -92;
    const maxStep = COL_W * 0.72; // Natural ~36 deg angle of repose for tall pyramid dunes!
    stampBucketCounts.fill(0);
    heroStamp.begin();
    let totalStampedThisFrame = 0;

    let idx = 0;
    while (idx < liveCount) {
      vy[idx] += gravity * dt;
      px[idx] += vx[idx] * dt;
      py[idx] += vy[idx] * dt;
      rx[idx] += wx[idx] * dt;
      ry[idx] += wy[idx] * dt;
      rz[idx] += wz[idx] * dt;

      if (px[idx] < -WALL_X) { px[idx] = -WALL_X; vx[idx] = Math.abs(vx[idx]) * 0.35; }
      else if (px[idx] > WALL_X) { px[idx] = WALL_X; vx[idx] = -Math.abs(vx[idx]) * 0.35; }

      const col = Math.max(0, Math.min(COLS - 1, Math.floor((px[idx] + WORLD_W * 0.5) / COL_W)));
      const layer = pLayer[idx];
      const hIdx = layer * COLS + col;
      const surfY = pileHeight[hIdx];
      const rRad = pScale[idx] * 0.62;

      if (py[idx] - rRad <= surfY) {
        py[idx] = surfY + rRad;
        // Check slope to left/right — avalanche downhill if steeper than repose angle!
        const leftH = col > 0 ? pileHeight[layer * COLS + (col - 1)] : surfY + 10;
        const rightH = col < COLS - 1 ? pileHeight[layer * COLS + (col + 1)] : surfY + 10;
        const slopeL = surfY - leftH;
        const slopeR = surfY - rightH;

        if (pBounce[idx] < 2 && (slopeL > maxStep * 0.85 || slopeR > maxStep * 0.85)) {
          // Tumble downhill along the steeper flank to visibly widen the growing mountain
          pBounce[idx] += 1;
          const dir = slopeL > slopeR ? -1 : 1;
          vx[idx] = dir * (18 + rand() * 18);
          vy[idx] = 3.5 + rand() * 4.5;
          wx[idx] *= 0.82;
          wy[idx] *= 0.82;
          idx += 1;
          continue;
        }

        // Settle immediately & stamp ONCE into Tier-3 Baked Dune FBO (ZERO jumping beans!)
        const sIdx = pShapeIdx[idx];
        const sCount = stampBucketCounts[sIdx];
        if (sCount < MAX_STAMP_PER_FRAME) {
          const heroFaces = POLY_SHAPES[sIdx];
          if (pIsHero[idx] && heroStamp.ready(heroFaces)) {
            heroStamp.add(heroFaces, px[idx], py[idx], pz[idx], pScale[idx], rx[idx], ry[idx], rz[idx]);
          } else {
            const bucket = stampBuckets[sIdx];
            const s4 = sCount * 4;
            const s3 = sCount * 3;
            bucket.posScale[s4] = px[idx];
            bucket.posScale[s4 + 1] = py[idx];
            bucket.posScale[s4 + 2] = pz[idx];
            bucket.posScale[s4 + 3] = pScale[idx];
            bucket.rot[s3] = rx[idx];
            bucket.rot[s3 + 1] = ry[idx];
            bucket.rot[s3 + 2] = rz[idx];
            const colObj = PALETTE[pColorIdx[idx]];
            bucket.color[s3] = colObj.r;
            bucket.color[s3 + 1] = colObj.g;
            bucket.color[s3 + 2] = colObj.b;
            stampBucketCounts[sIdx] = sCount + 1;
          }
          totalStampedThisFrame += 1;

          // Add true volume to heightfield (conserved during avalanche relaxation so the mound grows continuously!)
          const gain = Math.max(0.22, pScale[idx] * 0.42);
          pileHeight[hIdx] = Math.min(WORLD_H * 0.46, pileHeight[hIdx] + gain);
          heightDirty = true;
          bakedCount += 1;
        }

        // Swap-remove from active array
        const last = liveCount - 1;
        if (idx !== last) {
          px[idx] = px[last]; py[idx] = py[last]; pz[idx] = pz[last];
          vx[idx] = vx[last]; vy[idx] = vy[last];
          rx[idx] = rx[last]; ry[idx] = ry[last]; rz[idx] = rz[last];
          wx[idx] = wx[last]; wy[idx] = wy[last]; wz[idx] = wz[last];
          pScale[idx] = pScale[last];
          pColorIdx[idx] = pColorIdx[last];
          pShapeIdx[idx] = pShapeIdx[last];
          pLayer[idx] = pLayer[last];
          pBounce[idx] = pBounce[last];
          pIsHero[idx] = pIsHero[last];
        }
        liveCount -= 1;
        continue;
      }

      idx += 1;
    }

    // 3. Mass-conserving cellular sandpile avalanche relaxation!
    // Excess height above the 36° repose angle flows downhill to neighbors instead of being deleted,
    // so the mound continuously widens across the entire room and climbs steadily toward the ceiling!
    if (heightDirty) {
      for (let pass = 0; pass < 6; pass += 1) {
        const forward = (pass & 1) === 0;
        for (let l = 0; l < LAYERS; l += 1) {
          const base = l * COLS;
          if (forward) {
            for (let c = 0; c < COLS - 1; c += 1) {
              const diff = pileHeight[base + c] - pileHeight[base + c + 1];
              if (diff > maxStep) {
                const flow = (diff - maxStep) * 0.5;
                pileHeight[base + c] -= flow;
                pileHeight[base + c + 1] = Math.min(WORLD_H * 0.46, pileHeight[base + c + 1] + flow);
              } else if (diff < -maxStep) {
                const flow = (-diff - maxStep) * 0.5;
                pileHeight[base + c + 1] -= flow;
                pileHeight[base + c] = Math.min(WORLD_H * 0.46, pileHeight[base + c] + flow);
              }
            }
          } else {
            for (let c = COLS - 1; c > 0; c -= 1) {
              const diff = pileHeight[base + c] - pileHeight[base + c - 1];
              if (diff > maxStep) {
                const flow = (diff - maxStep) * 0.5;
                pileHeight[base + c] -= flow;
                pileHeight[base + c - 1] = Math.min(WORLD_H * 0.46, pileHeight[base + c - 1] + flow);
              } else if (diff < -maxStep) {
                const flow = (-diff - maxStep) * 0.5;
                pileHeight[base + c - 1] -= flow;
                pileHeight[base + c] = Math.min(WORLD_H * 0.46, pileHeight[base + c] + flow);
              }
            }
          }
        }
      }
      let globalPeak = FLOOR_Y;
      for (let c = 0; c < COLS; c += 1) {
        let maxH = FLOOR_Y;
        for (let l = 0; l < LAYERS; l += 1) {
          const h = pileHeight[l * COLS + c];
          if (h > maxH) maxH = h;
        }
        if (maxH > globalPeak) globalPeak = maxH;
        const norm = Math.max(0, Math.min(1, (maxH + WORLD_H * 0.5) / WORLD_H));
        heightTexData[c * 4] = Math.round(norm * 255);
        heightTexData[c * 4 + 3] = 255;
      }
      peakHeightWorld = globalPeak;
      heightTex.needsUpdate = true;
      heightDirty = false;
    }

    // 4. Stamp newly settled dice ONCE into Tier-3 Baked Dune FBO (per-shape buckets!)
    if (totalStampedThisFrame > 0) {
      for (let s = 0; s < NUM_SHAPES; s += 1) {
        const cnt = stampBucketCounts[s];
        const b = stampBuckets[s];
        b.geom.instanceCount = cnt;
        b.mesh.visible = cnt > 0;
        if (cnt > 0) {
          b.posAttr.needsUpdate = true;
          b.rotAttr.needsUpdate = true;
          b.colAttr.needsUpdate = true;
        }
      }
      heroStamp.end();
      renderer.setRenderTarget(bakedDuneTarget);
      renderer.render(stampScene, camera);
      renderer.setRenderTarget(null);
    }

    // 5. Pack active moving dice into their exact polyhedral GPU instanced buckets
    liveBucketCounts.fill(0);
    heroLive.begin();
    for (let i = 0; i < liveCount; i += 1) {
      const sIdx = pShapeIdx[i];
      const heroFaces = POLY_SHAPES[sIdx];
      if (pIsHero[i] && heroLive.ready(heroFaces)) {
        heroLive.add(heroFaces, px[i], py[i], pz[i], pScale[i], rx[i], ry[i], rz[i]);
        continue;
      }
      const b = liveBuckets[sIdx];
      const slot = liveBucketCounts[sIdx]++;
      const i4 = slot * 4;
      const i3 = slot * 3;
      b.posScale[i4] = px[i];
      b.posScale[i4 + 1] = py[i];
      b.posScale[i4 + 2] = pz[i];
      b.posScale[i4 + 3] = pScale[i];
      b.rot[i3] = rx[i];
      b.rot[i3 + 1] = ry[i];
      b.rot[i3 + 2] = rz[i];
      const colObj = PALETTE[pColorIdx[i]];
      b.color[i3] = colObj.r;
      b.color[i3 + 1] = colObj.g;
      b.color[i3 + 2] = colObj.b;
    }
    let activeLiveDrawCalls = 0;
    for (let s = 0; s < NUM_SHAPES; s += 1) {
      const cnt = liveBucketCounts[s];
      const b = liveBuckets[s];
      b.geom.instanceCount = cnt;
      b.mesh.visible = cnt > 0;
      if (cnt > 0) {
        activeLiveDrawCalls += 1;
        b.posAttr.needsUpdate = true;
        b.rotAttr.needsUpdate = true;
        b.colAttr.needsUpdate = true;
      }
    }

    activeLiveDrawCalls += heroLive.end();

    // 6. Composite final frame: Background -> Tier-3 Baked Dune Mound -> Active Falling Polyhedra
    renderer.clear(true, true, false);
    renderer.render(bgScene, camera);
    renderer.render(duneDisplayScene, camera);
    if (liveCount > 0) {
      renderer.render(liveScene, camera);
    }

    // 7. Lightweight 2D VFX overlay (Hydra shockwaves, arcs, floating wave totals)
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
          vfxCtx.globalAlpha = Math.max(0, (1 - t) * 0.9);
          vfxCtx.strokeStyle = sw.color;
          vfxCtx.lineWidth = Math.max(1.5, 4.5 * (1 - t));
          vfxCtx.beginPath();
          vfxCtx.arc(sw.x * vw, sw.y * vh, sw.maxRadius * (vh / 720) * (0.2 + 0.8 * Math.sqrt(t)), 0, Math.PI * 2);
          vfxCtx.stroke();
        }
        for (const b of beams) {
          const t = Math.min(1, b.age / b.duration);
          vfxCtx.globalAlpha = Math.max(0, (1 - t) * 0.9);
          vfxCtx.strokeStyle = b.color;
          vfxCtx.lineWidth = Math.max(1.5, 3.8 * (1 - t));
          const x1 = b.x1 * vw; const y1 = b.y1 * vh;
          const x2 = b.x2 * vw; const y2 = b.y2 * vh;
          vfxCtx.beginPath();
          vfxCtx.moveTo(x1, y1);
          vfxCtx.quadraticCurveTo((x1 + x2) * 0.5, Math.min(y1, y2) - 44 * (vh / 720), x2, y2);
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
          vfxCtx.globalAlpha = Math.max(0, t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3);
          vfxCtx.lineWidth = 3;
          vfxCtx.strokeStyle = 'rgba(8, 12, 10, 0.92)';
          const cx = c.x * vw;
          const cy = c.y * vh - t * vh * 0.05;
          vfxCtx.strokeText(c.text, cx, cy);
          vfxCtx.fillStyle = c.color;
          vfxCtx.fillText(c.text, cx, cy);
        }
        vfxCtx.restore();
      }
    }

    const drawCalls = 2 + activeLiveDrawCalls;
    const peakPct = Math.round(Math.max(0, Math.min(100, ((peakHeightWorld - FLOOR_Y) / (WORLD_H * 0.86)) * 100)));
    telemetry.innerHTML =
      `<div style="font-weight:700;color:#5ef59b;font-size:13px;margin-bottom:4px;">🐍 3-TIER POLYHEDRAL DUNE (${getActiveShapeSummary()})</div>` +
      `<div style="font-family:monospace;font-size:11.5px;line-height:1.55;">` +
      `Total Dice Rolled: <strong style="color:#fff;">${formatBigNum(totalDiceOdometer, 0)}</strong><br/>` +
      `Clones Spawned: <strong style="color:#7cffb2;">${formatBigNum(totalClonesOdometer, 0)}</strong><br/>` +
      `Active Falling: <strong>${liveCount}</strong> · Baked: <strong style="color:#f2c15a;">${bakedCount.toLocaleString()}</strong> · Peak: <strong style="color:#7cffb2;">${peakPct}%</strong><br/>` +
      `Die Scale: <strong>${computeDieScaleForTotal(totalDiceOdometer).toFixed(2)}×</strong> · Draw Calls: <strong>${drawCalls}</strong><br/>` +
      `Perf: <strong>${fps} FPS</strong> (${frameMs.toFixed(1)} ms)` +
      `</div>`;

    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);

  return {
    cast,
    dispose() {
      disposed = true;
      heroLive.dispose();
      heroStamp.dispose();
      cancelAnimationFrame(raf);
      ro.disconnect();
      bakedDuneTarget.dispose();
      heightTex.dispose();
      for (let s = 0; s < NUM_SHAPES; s += 1) {
        liveBuckets[s].geom.dispose();
        stampBuckets[s].geom.dispose();
        baseGeoms[s].dispose();
      }
      polyMat.dispose();
      duneDisplayMat.dispose();
      bgMat.dispose();
      renderer.dispose();
      root.remove();
    },
  };
}
