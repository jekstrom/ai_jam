/**
 * Live Combat Side-View 3-Tier Polyhedral Dune & Physics-Based Hero Dice Engine.
 *
 * Shares the exact proven architecture as `?spike=hydra` (`hydraSpikeScene.ts`):
 *  - Transparent WebGL2 orthographic side-view canvas layered over the combat room
 *  - 5 real heterogeneous instanced polyhedron buckets (d4, d6, d8, d12, d20 — zero fake shapes!)
 *  - Physics-based Hero Dice with 3D gravity, angular tumble, elastic floor bounces,
 *    die-to-die elastic collisions, and downhill slope avalanching
 *  - 320-column × 3-layer mass-conserving cellular sandpile heightfield (36° repose angle)
 *  - Tier-3 Stamp-and-Forget WebGLRenderTarget FBO + interior AO sand-fill shader
 *    (zero jumping beans, smooth scale-down from big hero dice -> crystalline sand, 60 FPS)
 */
import * as THREE from 'three';
import { HeroSideLayer } from './heroSideLayer.ts';
import { AVAILABLE_HERO_MODELS, isHeroModelFace } from './heroDieModels.ts';

export type CombatDieTint = 'bone' | 'ember' | 'steel' | 'hydra' | 'amethyst';

export interface HeroDieThrowSpec {
  faces: number;
  tint: CombatDieTint;
  /** Normalized screen X [0..1] to launch toward (defaults near center floor). */
  targetNormX?: number;
  /** Optional scale multiplier (defaults to 1.0). */
  scaleBoost?: number;
  /** Rolled result, shown toward the camera as the hero die settles. */
  rolledValue?: number;
}

interface InstancedShapeBucket {
  mesh: THREE.Mesh;
  geom: THREE.InstancedBufferGeometry;
  posScale: Float32Array;
  rot: Float32Array;
  color: Float32Array;
  posAttr: THREE.InstancedBufferAttribute;
  rotAttr: THREE.InstancedBufferAttribute;
  colAttr: THREE.InstancedBufferAttribute;
}

interface PourJob {
  remaining: number;
  ratePerSec: number;
  originX: number;
  originY: number;
  spreadX: number;
  colorIdx: number;
  shapeIdx: number;
  faces: number;
  dieScale: number;
  carry: number;
}

const WORLD_W = 160;
const WORLD_H = 90;
// Grounded on the muddy forest road at the battlers' feet (just above the bottom Cast bar),
// with 3 perspective depth bands so dice read as strewn naturally across the landscape.
const FLOOR_Y = -22.5;
const LAYER_FLOOR_Y = [-22.5, -18.8, -15.2] as const;
const LAYER_PERSP_SCALE = [1.0, 0.87, 0.75] as const;
const WALL_X = 68;
const COLS = 320;
const LAYERS = 3;
const COL_W = WORLD_W / COLS;
const MAX_ACTIVE_DICE = 4_000;
const MAX_STAMP_PER_FRAME = 4_000;
const POLY_SHAPES = [4, 6, 8, 12, 20] as const;
const NUM_SHAPES = POLY_SHAPES.length;

const PALETTE: readonly THREE.Color[] = [
  new THREE.Color(0xe6d6b4), // 0: bone (attack)
  new THREE.Color(0xffaa4c), // 1: ember (blade heat)
  new THREE.Color(0x6ec0ff), // 2: steel (parry)
  new THREE.Color(0x5ef59b), // 3: hydra (emerald)
  new THREE.Color(0xb072ff), // 4: amethyst (pip arcane)
];

function tintToColorIdx(tint: CombatDieTint): number {
  switch (tint) {
    case 'ember': return 1;
    case 'steel': return 2;
    case 'hydra': return 3;
    case 'amethyst': return 4;
    default: return 0;
  }
}

function facesToShapeIdx(faces: number): number {
  if (faces <= 4) return 0;
  if (faces <= 6) return 1;
  if (faces <= 8) return 2;
  if (faces <= 12) return 3;
  return 4;
}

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
          cy * cz, sx * sy * cz - cx * sz, cx * sy * cz + sx * sz,
          cy * sz, sx * sy * sz + cx * cz, cx * sy * sz - sx * cz,
          -sy,     sx * cy,                cx * cy
        );
      }

      void main() {
        mat3 rm = eulerMat(aRot);
        vec3 wp = rm * (position * aPosScale.w) + aPosScale.xyz;
        vNormal = normalize(rm * normal);
        vColor = aColor;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      varying vec3 vNormal;
      void main() {
        vec3 n = normalize(vNormal);
        float key = max(dot(n, normalize(vec3(0.45, 0.82, 0.65))), 0.0);
        float rim = max(dot(n, normalize(vec3(-0.6, 0.35, 0.45))), 0.0);
        float amb = 0.24 + max(0.0, n.y) * 0.14;
        vec3 lit = vColor * (amb + key * 0.82) + vec3(0.48, 0.92, 0.68) * rim * 0.20;
        gl_FragColor = vec4(lit, 1.0);
      }
    `,
  });
}

function buildInstancedBucket(
  baseGeom: THREE.BufferGeometry,
  maxInstances: number,
  material: THREE.ShaderMaterial,
): InstancedShapeBucket {
  const geom = new THREE.InstancedBufferGeometry();
  geom.setAttribute('position', baseGeom.getAttribute('position'));
  geom.setAttribute('normal', baseGeom.getAttribute('normal'));

  const posScale = new Float32Array(maxInstances * 4);
  const rot = new Float32Array(maxInstances * 3);
  const color = new Float32Array(maxInstances * 3);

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

  const mesh = new THREE.Mesh(geom, material);
  mesh.frustumCulled = false;
  return { mesh, geom, posScale, rot, color, posAttr, rotAttr, colAttr };
}

export class CombatDuneEngine {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly camera: THREE.OrthographicCamera;
  private readonly bakedDuneTarget: THREE.WebGLRenderTarget;
  private readonly heightTexData: Uint8Array;
  private readonly heightTex: THREE.DataTexture;
  private readonly duneDisplayScene: THREE.Scene;
  private readonly duneDisplayMat: THREE.ShaderMaterial;
  private readonly liveScene: THREE.Scene;
  private readonly stampScene: THREE.Scene;
  private readonly polyMat: THREE.ShaderMaterial;
  private readonly baseGeoms: THREE.BufferGeometry[];
  private readonly liveBuckets: InstancedShapeBucket[];
  private readonly stampBuckets: InstancedShapeBucket[];
  private readonly liveBucketCounts = new Int32Array(NUM_SHAPES);
  private readonly stampBucketCounts = new Int32Array(NUM_SHAPES);

  // Zero-GC SoA active moving/hero dice buffers
  private readonly px = new Float32Array(MAX_ACTIVE_DICE);
  private readonly py = new Float32Array(MAX_ACTIVE_DICE);
  private readonly pz = new Float32Array(MAX_ACTIVE_DICE);
  private readonly vx = new Float32Array(MAX_ACTIVE_DICE);
  private readonly vy = new Float32Array(MAX_ACTIVE_DICE);
  private readonly rx = new Float32Array(MAX_ACTIVE_DICE);
  private readonly ry = new Float32Array(MAX_ACTIVE_DICE);
  private readonly rz = new Float32Array(MAX_ACTIVE_DICE);
  private readonly wx = new Float32Array(MAX_ACTIVE_DICE);
  private readonly wy = new Float32Array(MAX_ACTIVE_DICE);
  private readonly wz = new Float32Array(MAX_ACTIVE_DICE);
  private readonly pScale = new Float32Array(MAX_ACTIVE_DICE);
  private readonly pColorIdx = new Uint8Array(MAX_ACTIVE_DICE);
  private readonly pShapeIdx = new Uint8Array(MAX_ACTIVE_DICE);
  private readonly pLayer = new Uint8Array(MAX_ACTIVE_DICE);
  private readonly pBounce = new Uint8Array(MAX_ACTIVE_DICE);
  private readonly pIsHero = new Uint8Array(MAX_ACTIVE_DICE);
  private readonly pHeroFaces = new Uint8Array(MAX_ACTIVE_DICE);
  private readonly pHeroValue = new Uint8Array(MAX_ACTIVE_DICE);
  private readonly pHeroAge = new Float32Array(MAX_ACTIVE_DICE);
  private readonly pHeroSettle = new Float32Array(MAX_ACTIVE_DICE);
  private readonly heroLive: HeroSideLayer;
  private readonly heroStamp: HeroSideLayer;
  private liveCount = 0;
  private bakedCount = 0;
  private totalSpawnedCount = 0;

  private readonly pileHeight = new Float32Array(LAYERS * COLS);
  private heightDirty = true;
  private readonly pourJobs: PourJob[] = [];
  private visRng = 0x7a2b51d3;
  private disposed = false;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'combat-dune-gl';
    this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none;';

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.autoClear = false;

    this.camera = new THREE.OrthographicCamera(
      -WORLD_W * 0.5,
      WORLD_W * 0.5,
      WORLD_H * 0.5,
      -WORLD_H * 0.5,
      -200,
      200,
    );
    this.camera.position.set(0, 0, 100);
    this.camera.lookAt(0, 0, 0);

    // Tier-3 Stamp-and-Forget Baked Dune RenderTarget (transparent alpha!)
    this.bakedDuneTarget = new THREE.WebGLRenderTarget(1280, 720, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      depthBuffer: true,
    });

    this.heightTexData = new Uint8Array(COLS * 4);
    this.heightTex = new THREE.DataTexture(this.heightTexData, COLS, 1, THREE.RGBAFormat);
    this.heightTex.magFilter = THREE.LinearFilter;
    this.heightTex.minFilter = THREE.LinearFilter;
    this.heightTex.needsUpdate = true;

    this.duneDisplayScene = new THREE.Scene();
    this.duneDisplayMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uDuneTex: { value: this.bakedDuneTarget.texture },
        uHeightTex: { value: this.heightTex },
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
          float grain = fract(sin(dot(floor(vUv * vec2(720.0, 405.0)), vec2(12.9898, 78.233))) * 43758.5453);
          float depth = clamp((maxYNorm - vUv.y) * 5.0, 0.0, 1.0);
          vec3 interiorSand = mix(vec3(0.24, 0.28, 0.23), vec3(0.10, 0.13, 0.12), depth) * (0.78 + grain * 0.44);
          vec3 col = mix(interiorSand, stamped.rgb, stamped.a);
          float outA = max(stamped.a, belowCrest * 0.94);
          if (outA < 0.01) discard;
          gl_FragColor = vec4(col, outA);
        }
      `,
    });
    const duneQuad = new THREE.Mesh(new THREE.PlaneGeometry(WORLD_W, WORLD_H), this.duneDisplayMat);
    duneQuad.position.z = -12;
    this.duneDisplayScene.add(duneQuad);

    this.liveScene = new THREE.Scene();
    this.stampScene = new THREE.Scene();
    this.polyMat = createInstancedPolyMaterial();
    this.baseGeoms = POLY_SHAPES.map((f) => createPolyhedronGeometry(f));
    this.liveBuckets = this.baseGeoms.map((g) => buildInstancedBucket(g, MAX_ACTIVE_DICE, this.polyMat));
    this.stampBuckets = this.baseGeoms.map((g) => buildInstancedBucket(g, MAX_STAMP_PER_FRAME, this.polyMat));
    for (let s = 0; s < NUM_SHAPES; s += 1) {
      this.liveScene.add(this.liveBuckets[s].mesh);
      this.stampScene.add(this.stampBuckets[s].mesh);
    }

    this.heroLive = new HeroSideLayer(this.liveScene, 'combat');
    this.heroStamp = new HeroSideLayer(this.stampScene, 'combat');
    // Preload all textured GLB hero die models immediately so every thrown & cloned die
    // renders with the real polyhedral meshes (never flat untextured fallback cubes).
    for (const faces of [4, 6, 8, 10, 12, 20] as const) {
      this.heroLive.request(faces);
      this.heroStamp.request(faces);
    }

    this.clear();
  }

  private rand(): number {
    let x = this.visRng;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.visRng = x;
    return (x >>> 0) / 4294967296;
  }

  private computeDieScale(): number {
    const log10Approx = Math.log10(Math.max(1, this.totalSpawnedCount));
    if (log10Approx <= 1.2) return 2.35;
    const t = Math.min(1, (log10Approx - 1.2) / 3.8);
    return 2.35 - t * 1.67; // smoothly scales from big hero dice (2.35) -> crystalline sand (0.68)
  }

  clear(): void {
    const prev = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.bakedDuneTarget);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.clear(true, true, false);
    this.renderer.setRenderTarget(prev);
    for (let l = 0; l < LAYERS; l += 1) {
      const base = l * COLS;
      this.pileHeight.fill(LAYER_FLOOR_Y[l], base, base + COLS);
    }
    this.heightDirty = true;
    this.liveCount = 0;
    this.bakedCount = 0;
    this.totalSpawnedCount = 0;
    this.pourJobs.length = 0;
  }

  /** Launches physics-based 3D polyhedral Hero Dice across the forest floor! */
  throwHeroDice(specs: readonly HeroDieThrowSpec[]): void {
    for (const spec of specs) {
      if (this.liveCount >= MAX_ACTIVE_DICE) break;
      const i = this.liveCount++;
      this.totalSpawnedCount += 1;
      const layer = Math.floor(this.rand() * LAYERS);
      const targetWorldX = ((spec.targetNormX ?? (0.36 + this.rand() * 0.28)) - 0.5) * WORLD_W;

      // Launch with a lively toss arc across the muddy clearing + energetic 3-axis tumble
      const throwDir = targetWorldX >= 0 ? 1 : -1;
      this.px[i] = Math.max(-WALL_X, Math.min(WALL_X, targetWorldX - throwDir * (14 + this.rand() * 14)));
      this.py[i] = LAYER_FLOOR_Y[layer] + 22 + this.rand() * 14;
      this.pz[i] = -layer * 2.2 - this.rand() * 0.8;
      this.vx[i] = throwDir * (20 + this.rand() * 24) + (this.rand() - 0.5) * 14;
      this.vy[i] = 14 + this.rand() * 16;
      this.rx[i] = this.rand() * Math.PI * 2;
      this.ry[i] = this.rand() * Math.PI * 2;
      this.rz[i] = this.rand() * Math.PI * 2;
      const spinSign = this.vx[i] >= 0 ? -1 : 1;
      this.wx[i] = (this.rand() - 0.5) * 28;
      this.wy[i] = (this.rand() - 0.5) * 26;
      this.wz[i] = spinSign * (14 + this.rand() * 16);
      const baseScale = this.computeDieScale() * (spec.scaleBoost ?? 1.0) * LAYER_PERSP_SCALE[layer];
      this.pScale[i] = baseScale * (0.92 + this.rand() * 0.16);
      this.pColorIdx[i] = tintToColorIdx(spec.tint);
      this.pShapeIdx[i] = facesToShapeIdx(spec.faces);
      this.pLayer[i] = layer;
      this.pBounce[i] = 0;
      this.pIsHero[i] = 1;
      const heroFaces = isHeroModelFace(spec.faces) ? spec.faces : 0;
      this.pHeroFaces[i] = heroFaces;
      this.pHeroValue[i] = spec.rolledValue !== undefined ? Math.trunc(spec.rolledValue) : 0;
      this.pHeroAge[i] = 0;
      this.pHeroSettle[i] = 0;
      if (heroFaces > 0) {
        this.heroLive.request(heroFaces);
        this.heroStamp.request(heroFaces);
      }
    }
  }

  /** Pours a Hydra clone wave into the rising heterogeneous polyhedral dune! */
  pourCloneWave(count: number, faces: number, tint: CombatDieTint, originNormX = 0.5): void {
    const capped = Math.min(18_000, Math.max(1, Math.round(count)));
    this.totalSpawnedCount += capped;
    // Poured clones keep the textured models only for the six GLB dice.
    if (AVAILABLE_HERO_MODELS.has(faces)) {
      this.heroLive.request(faces);
      this.heroStamp.request(faces);
    }
    this.pourJobs.push({
      remaining: capped,
      ratePerSec: Math.min(12_000, Math.max(90, capped * 2.4)),
      originX: (originNormX - 0.5) * WORLD_W,
      originY: 36,
      spreadX: capped > 40 ? 22 : 12,
      colorIdx: tintToColorIdx(tint),
      shapeIdx: facesToShapeIdx(faces),
      faces,
      dieScale: this.computeDieScale(),
      carry: 0,
    });
  }

  private spawnPourDie(job: PourJob): void {
    if (this.liveCount >= MAX_ACTIVE_DICE) return;
    const i = this.liveCount++;
    const layer = Math.floor(this.rand() * LAYERS);
    this.px[i] = Math.max(-WALL_X, Math.min(WALL_X, job.originX + (this.rand() - 0.5) * job.spreadX));
    this.py[i] = job.originY + (this.rand() - 0.5) * 4;
    this.pz[i] = -layer * 2.2 - this.rand() * 0.8;
    this.vx[i] = (this.rand() - 0.5) * 20;
    this.vy[i] = -14 - this.rand() * 14;
    this.rx[i] = this.rand() * Math.PI * 2;
    this.ry[i] = this.rand() * Math.PI * 2;
    this.rz[i] = this.rand() * Math.PI * 2;
    this.wx[i] = (this.rand() - 0.5) * 12;
    this.wy[i] = (this.rand() - 0.5) * 12;
    this.wz[i] = (this.rand() - 0.5) * 12;
    this.pScale[i] = job.dieScale * LAYER_PERSP_SCALE[layer] * (0.9 + this.rand() * 0.2);
    this.pColorIdx[i] = job.colorIdx;
    this.pShapeIdx[i] = job.shapeIdx;
    this.pLayer[i] = layer;
    this.pBounce[i] = 0;
    this.pIsHero[i] = 0;
    this.pHeroFaces[i] = AVAILABLE_HERO_MODELS.has(job.faces) ? job.faces : 0;
    this.pHeroValue[i] = 0;
    this.pHeroAge[i] = 0;
    this.pHeroSettle[i] = 0;
  }

  stepAndRender(dt: number, width: number, height: number): void {
    if (this.disposed) return;
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.renderer.setSize(width, height, false);
    }

    // 1. Drain pour jobs
    for (let j = this.pourJobs.length - 1; j >= 0; j -= 1) {
      const job = this.pourJobs[j];
      job.carry += job.ratePerSec * dt;
      const budget = Math.min(job.remaining, Math.floor(job.carry), MAX_ACTIVE_DICE - this.liveCount);
      if (budget > 0) {
        for (let k = 0; k < budget; k += 1) this.spawnPourDie(job);
        job.remaining -= budget;
        job.carry -= budget;
      }
      if (job.remaining <= 0) this.pourJobs.splice(j, 1);
    }

    // 2. Elastic die-to-die collisions among active Hero Dice (real tactile clack & bounce!)
    const heroLimit = Math.min(this.liveCount, 64);
    for (let i = 0; i < heroLimit; i += 1) {
      if (!this.pIsHero[i]) continue;
      for (let j = i + 1; j < heroLimit; j += 1) {
        if (!this.pIsHero[j]) continue;
        const dx = this.px[j] - this.px[i];
        const dy = this.py[j] - this.py[i];
        const minDist = (this.pScale[i] + this.pScale[j]) * 0.85;
        const distSq = dx * dx + dy * dy;
        if (distSq > 1e-5 && distSq < minDist * minDist) {
          const dist = Math.sqrt(distSq);
          const nx = dx / dist;
          const ny = dy / dist;
          const overlap = (minDist - dist) * 0.5;
          this.px[i] -= nx * overlap;
          this.py[i] -= ny * overlap;
          this.px[j] += nx * overlap;
          this.py[j] += ny * overlap;
          const relN = (this.vx[j] - this.vx[i]) * nx + (this.vy[j] - this.vy[i]) * ny;
          if (relN < 0) {
            const imp = -1.42 * relN * 0.5;
            this.vx[i] -= imp * nx;
            this.vy[i] -= imp * ny;
            this.vx[j] += imp * nx;
            this.vy[j] += imp * ny;
            this.wz[i] -= imp * 0.35;
            this.wz[j] += imp * 0.35;
          }
        }
      }
    }

    // 3. Step active falling/bouncing dice & stamp settled dice ONCE into Tier-3 FBO
    const gravity = -96;
    const maxStep = COL_W * 0.72;
    this.stampBucketCounts.fill(0);
    this.heroStamp.begin();
    let totalStamped = 0;

    let idx = 0;
    while (idx < this.liveCount) {
      if (this.pIsHero[idx]) this.pHeroAge[idx] += dt;
      this.vy[idx] += gravity * dt;
      this.px[idx] += this.vx[idx] * dt;
      this.py[idx] += this.vy[idx] * dt;
      this.rx[idx] += this.wx[idx] * dt;
      this.ry[idx] += this.wy[idx] * dt;
      this.rz[idx] += this.wz[idx] * dt;

      if (this.px[idx] < -WALL_X) { this.px[idx] = -WALL_X; this.vx[idx] = Math.abs(this.vx[idx]) * 0.4; }
      else if (this.px[idx] > WALL_X) { this.px[idx] = WALL_X; this.vx[idx] = -Math.abs(this.vx[idx]) * 0.4; }

      const col = Math.max(0, Math.min(COLS - 1, Math.floor((this.px[idx] + WORLD_W * 0.5) / COL_W)));
      const layer = this.pLayer[idx];
      const hIdx = layer * COLS + col;
      const surfY = this.pileHeight[hIdx];
      const rRad = this.pScale[idx] * 0.62;

      if (this.py[idx] - rRad <= surfY) {
        this.py[idx] = surfY + rRad;
        const leftH = col > 0 ? this.pileHeight[layer * COLS + (col - 1)] : surfY + 10;
        const rightH = col < COLS - 1 ? this.pileHeight[layer * COLS + (col + 1)] : surfY + 10;
        const slopeL = surfY - leftH;
        const slopeR = surfY - rightH;

        // Hero dice: lively multi-bounce corner kicks + physical ground rolling across faces!
        if (this.pIsHero[idx]) {
          if (this.pBounce[idx] < 4 && Math.abs(this.vy[idx]) > 7.5) {
            this.pBounce[idx] += 1;
            const bounceNum = this.pBounce[idx];
            // Restitution + slight random corner kick so each impact flips the die onto a new face
            this.vy[idx] = Math.abs(this.vy[idx]) * (0.54 - bounceNum * 0.04) + 1.5;
            this.vx[idx] = this.vx[idx] * 0.78 + (this.rand() - 0.5) * 9.0;
            this.wx[idx] = this.wx[idx] * 0.72 + (this.rand() - 0.5) * 14.0;
            this.wy[idx] = this.wy[idx] * 0.72 + (this.rand() - 0.5) * 14.0;
            this.wz[idx] = -this.vx[idx] * 0.78 + (this.rand() - 0.5) * 6.0;
            idx += 1;
            continue;
          }
          // Ground-roll phase: slide/roll along the muddy path with matching angular tumble,
          // then smoothly rock onto the final rolled face only as it comes to rest.
          this.vy[idx] = 0;
          const damp = Math.exp(-3.8 * dt);
          this.vx[idx] *= damp;
          this.wx[idx] *= damp;
          this.wy[idx] *= damp;
          this.wz[idx] = -this.vx[idx] * 0.92;
          const speed = Math.abs(this.vx[idx]);
          if (speed < 14 || this.pHeroAge[idx] > 0.75) {
            this.pHeroSettle[idx] = Math.min(1, this.pHeroSettle[idx] + dt * 3.8);
          }
          if (this.pHeroSettle[idx] < 0.98 && this.pHeroAge[idx] < 1.55) {
            idx += 1;
            continue;
          }
        } else if (this.pBounce[idx] < 2 && (slopeL > maxStep * 0.85 || slopeR > maxStep * 0.85)) {
          this.pBounce[idx] += 1;
          const dir = slopeL > slopeR ? -1 : 1;
          this.vx[idx] = dir * (16 + this.rand() * 16);
          this.vy[idx] = 3.5 + this.rand() * 4.5;
          idx += 1;
          continue;
        }

        // Stamp settled die ONCE into Tier-3 FBO (zero jumping beans!)
        const sIdx = this.pShapeIdx[idx];
        const sCount = this.stampBucketCounts[sIdx];
        if (sCount < MAX_STAMP_PER_FRAME) {
          const heroFaces = this.pHeroFaces[idx];
          if (heroFaces > 0 && this.heroStamp.ready(heroFaces)) {
            this.heroStamp.add(heroFaces, this.px[idx], this.py[idx], this.pz[idx], this.pScale[idx],
              this.rx[idx], this.ry[idx], this.rz[idx], this.pHeroValue[idx], this.pIsHero[idx] ? 1 : 0);
          } else {
            const b = this.stampBuckets[sIdx];
            const s4 = sCount * 4;
            const s3 = sCount * 3;
            b.posScale[s4] = this.px[idx];
            b.posScale[s4 + 1] = this.py[idx];
            b.posScale[s4 + 2] = this.pz[idx];
            b.posScale[s4 + 3] = this.pScale[idx];
            b.rot[s3] = this.rx[idx];
            b.rot[s3 + 1] = this.ry[idx];
            b.rot[s3 + 2] = this.rz[idx];
            const c = PALETTE[this.pColorIdx[idx]];
            b.color[s3] = c.r;
            b.color[s3 + 1] = c.g;
            b.color[s3 + 2] = c.b;
            this.stampBucketCounts[sIdx] = sCount + 1;
          }
          totalStamped += 1;

          const gain = Math.max(0.22, this.pScale[idx] * 0.4);
          this.pileHeight[hIdx] = Math.min(WORLD_H * 0.42, this.pileHeight[hIdx] + gain);
          this.heightDirty = true;
          this.bakedCount += 1;
        }

        const last = this.liveCount - 1;
        if (idx !== last) {
          this.px[idx] = this.px[last]; this.py[idx] = this.py[last]; this.pz[idx] = this.pz[last];
          this.vx[idx] = this.vx[last]; this.vy[idx] = this.vy[last];
          this.rx[idx] = this.rx[last]; this.ry[idx] = this.ry[last]; this.rz[idx] = this.rz[last];
          this.wx[idx] = this.wx[last]; this.wy[idx] = this.wy[last]; this.wz[idx] = this.wz[last];
          this.pScale[idx] = this.pScale[last];
          this.pColorIdx[idx] = this.pColorIdx[last];
          this.pShapeIdx[idx] = this.pShapeIdx[last];
          this.pLayer[idx] = this.pLayer[last];
          this.pBounce[idx] = this.pBounce[last];
          this.pIsHero[idx] = this.pIsHero[last];
          this.pHeroFaces[idx] = this.pHeroFaces[last];
          this.pHeroValue[idx] = this.pHeroValue[last];
          this.pHeroAge[idx] = this.pHeroAge[last];
          this.pHeroSettle[idx] = this.pHeroSettle[last];
        }
        this.liveCount -= 1;
        continue;
      }
      idx += 1;
    }

    // 4. Mass-conserving cellular sandpile avalanche relaxation
    if (this.heightDirty) {
      for (let pass = 0; pass < 6; pass += 1) {
        const forward = (pass & 1) === 0;
        for (let l = 0; l < LAYERS; l += 1) {
          const base = l * COLS;
          if (forward) {
            for (let c = 0; c < COLS - 1; c += 1) {
              const diff = this.pileHeight[base + c] - this.pileHeight[base + c + 1];
              if (diff > maxStep) {
                const flow = (diff - maxStep) * 0.5;
                this.pileHeight[base + c] -= flow;
                this.pileHeight[base + c + 1] = Math.min(WORLD_H * 0.42, this.pileHeight[base + c + 1] + flow);
              } else if (diff < -maxStep) {
                const flow = (-diff - maxStep) * 0.5;
                this.pileHeight[base + c + 1] -= flow;
                this.pileHeight[base + c] = Math.min(WORLD_H * 0.42, this.pileHeight[base + c] + flow);
              }
            }
          } else {
            for (let c = COLS - 1; c > 0; c -= 1) {
              const diff = this.pileHeight[base + c] - this.pileHeight[base + c - 1];
              if (diff > maxStep) {
                const flow = (diff - maxStep) * 0.5;
                this.pileHeight[base + c] -= flow;
                this.pileHeight[base + c - 1] = Math.min(WORLD_H * 0.42, this.pileHeight[base + c - 1] + flow);
              } else if (diff < -maxStep) {
                const flow = (-diff - maxStep) * 0.5;
                this.pileHeight[base + c - 1] -= flow;
                this.pileHeight[base + c] = Math.min(WORLD_H * 0.42, this.pileHeight[base + c] + flow);
              }
            }
          }
        }
      }
      for (let c = 0; c < COLS; c += 1) {
        let maxH = FLOOR_Y;
        for (let l = 0; l < LAYERS; l += 1) {
          const h = this.pileHeight[l * COLS + c];
          // Only draw interior dune fill where dice have genuinely stacked into a mound above that layer's floor
          if (h > LAYER_FLOOR_Y[l] + 2.2 && h > maxH) maxH = h;
        }
        const norm = Math.max(0, Math.min(1, (maxH + WORLD_H * 0.5) / WORLD_H));
        this.heightTexData[c * 4] = Math.round(norm * 255);
        this.heightTexData[c * 4 + 3] = 255;
      }
      this.heightTex.needsUpdate = true;
      this.heightDirty = false;
    }

    // 5. Stamp settled dice into Tier-3 FBO
    if (totalStamped > 0) {
      for (let s = 0; s < NUM_SHAPES; s += 1) {
        const cnt = this.stampBucketCounts[s];
        const b = this.stampBuckets[s];
        b.geom.instanceCount = cnt;
        b.mesh.visible = cnt > 0;
        if (cnt > 0) {
          b.posAttr.needsUpdate = true;
          b.rotAttr.needsUpdate = true;
          b.colAttr.needsUpdate = true;
        }
      }
      this.heroStamp.end();
      this.renderer.setRenderTarget(this.bakedDuneTarget);
      this.renderer.render(this.stampScene, this.camera);
      this.renderer.setRenderTarget(null);
    }

    // 6. Pack active moving/hero dice into GPU instanced buckets
    this.liveBucketCounts.fill(0);
    this.heroLive.begin();
    for (let i = 0; i < this.liveCount; i += 1) {
      const sIdx = this.pShapeIdx[i];
      const heroFaces = this.pHeroFaces[i];
      if (heroFaces > 0 && this.heroLive.ready(heroFaces)) {
        this.heroLive.add(heroFaces, this.px[i], this.py[i], this.pz[i], this.pScale[i],
          this.rx[i], this.ry[i], this.rz[i], this.pHeroValue[i], this.pIsHero[i] ? this.pHeroSettle[i] : 0);
        continue;
      }
      const b = this.liveBuckets[sIdx];
      const slot = this.liveBucketCounts[sIdx]++;
      const i4 = slot * 4;
      const i3 = slot * 3;
      b.posScale[i4] = this.px[i];
      b.posScale[i4 + 1] = this.py[i];
      b.posScale[i4 + 2] = this.pz[i];
      b.posScale[i4 + 3] = this.pScale[i];
      b.rot[i3] = this.rx[i];
      b.rot[i3 + 1] = this.ry[i];
      b.rot[i3 + 2] = this.rz[i];
      const c = PALETTE[this.pColorIdx[i]];
      b.color[i3] = c.r;
      b.color[i3 + 1] = c.g;
      b.color[i3 + 2] = c.b;
    }
    for (let s = 0; s < NUM_SHAPES; s += 1) {
      const cnt = this.liveBucketCounts[s];
      const b = this.liveBuckets[s];
      b.geom.instanceCount = cnt;
      b.mesh.visible = cnt > 0;
      if (cnt > 0) {
        b.posAttr.needsUpdate = true;
        b.rotAttr.needsUpdate = true;
        b.colAttr.needsUpdate = true;
      }
    }

    this.heroLive.end();

    // 7. Composite transparent frame: Tier-3 Baked Dune -> Active Physics Hero Dice
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.clear(true, true, false);
    if (this.bakedCount > 0) {
      this.renderer.render(this.duneDisplayScene, this.camera);
    }
    if (this.liveCount > 0) {
      this.renderer.render(this.liveScene, this.camera);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.heroLive.dispose();
    this.heroStamp.dispose();
    this.bakedDuneTarget.dispose();
    this.heightTex.dispose();
    for (let s = 0; s < NUM_SHAPES; s += 1) {
      this.liveBuckets[s].geom.dispose();
      this.stampBuckets[s].geom.dispose();
      this.baseGeoms[s].dispose();
    }
    this.polyMat.dispose();
    this.duneDisplayMat.dispose();
    this.renderer.dispose();
    this.canvas.remove();
  }
}
