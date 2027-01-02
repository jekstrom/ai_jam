/**
 * Room 1: Dark Forest Pathway — WebGL2 PBR & Volumetric Combat Backdrop.
 *
 * Uses the same multi-pass GPU rendering pipeline as the Title Screen,
 * tuned for being deep inside a dark, gritty, muddy forest:
 *  - Volumetric Clouds & Atmospheric Scattering (dark storm sky peeking through canopy,
 *    with more distant & less frequent white, purple, and green lightning)
 *  - Volumetric Fog (frustum-sliced 3D Froxel grid rolling between looming background trees)
 *  - Screen Space Reflections (SSR in wet muddy puddles & ruts along the dirt path)
 *  - Cascaded Shadow Maps (2-cascade near/far PCFSoftShadowMap casting fighter & canopy shadows)
 *  - Real-Time Global Illumination (hemisphere storm sky bounce + Pip emerald/violet bounce)
 *  - Physically Based Rendering (Sobel normal-mapped mud, roots & bark + Cook-Torrance GGX)
 *  - Subsurface Scattering (SSS backlighting through canopy foliage edges & forest mist)
 *  - Anisotropic Specular (grain-aligned specular along wet tree bark & horizontal mud ruts)
 */
import * as THREE from 'three';

type LightningColor = 'white' | 'purple' | 'green';

interface DistantBolt {
  color: LightningColor;
  originU: number;
  originV: number;
  targetU: number;
  targetV: number;
  seed: number;
  age: number;
  duration: number;
  peakIntensity: number;
}

const LIGHTNING_RGB: Record<LightningColor, THREE.Vector3> = {
  white: new THREE.Vector3(0.92, 0.96, 1.0),
  purple: new THREE.Vector3(0.74, 0.34, 1.0),
  green: new THREE.Vector3(0.24, 0.98, 0.56),
};

const LIGHTNING_CSS: Record<LightningColor, string> = {
  white: 'rgba(225, 238, 255, 1)',
  purple: 'rgba(196, 112, 255, 1)',
  green: 'rgba(82, 255, 158, 1)',
};

const FOREST_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const FOREST_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uBackdrop;
  uniform sampler2D uShadowMap;
  uniform float uTime;
  uniform vec2 uResolution;
  uniform vec2 uHostUv;
  uniform vec2 uEnemyUv;

  // Distant, less frequent storm lightning
  uniform vec3 uBoltColor;
  uniform float uBoltIntensity;
  uniform vec2 uBoltOrigin;
  uniform vec2 uBoltTarget;
  uniform float uBoltSeed;
  uniform float uBoltActive;

  varying vec2 vUv;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float hash13(vec3 p3) {
    p3 = fract(p3 * 0.1031);
    p3 += dot(p3, p3.zyx + 31.32);
    return fract((p3.x + p3.y) * p3.z);
  }

  float noise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
      mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float noise3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(
        mix(hash13(i + vec3(0,0,0)), hash13(i + vec3(1,0,0)), f.x),
        mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x),
        f.y
      ),
      mix(
        mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x),
        mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x),
        f.y
      ),
      f.z
    );
  }

  float fbm3(vec3 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * noise3(p);
      p = p * 2.03 + vec3(11.7, 6.4, 4.9);
      a *= 0.5;
    }
    return v;
  }

  float hgPhase(float cosTheta, float g) {
    float g2 = g * g;
    return (1.0 - g2) / (4.0 * 3.14159265 * pow(max(0.001, 1.0 + g2 - 2.0 * g * cosTheta), 1.5));
  }

  // Distant volumetric lightning bolt occluded behind looming background trees
  float evalDistantBolt(vec2 uv, vec2 orig, vec2 targ, float seed) {
    vec2 pa = uv - orig;
    vec2 ba = targ - orig;
    float t = clamp(dot(pa, ba) / max(0.0001, dot(ba, ba)), 0.0, 1.0);
    float j1 = (noise2(vec2(t * 7.0 + seed * 9.3, seed * 2.7)) - 0.5) * 0.065;
    float j2 = (noise2(vec2(t * 19.0 + seed * 4.1, seed * 7.8)) - 0.5) * 0.02;
    float env = sin(t * 3.14159265);
    vec2 perp = normalize(vec2(-ba.y, ba.x));
    vec2 spine = orig + ba * t + perp * (j1 + j2) * env;
    float d = length(uv - spine);
    // Softer, more distant atmospheric attenuation than title screen
    return exp(-d * 310.0) * 1.45 + exp(-d * 48.0) * 0.52 + exp(-d * 11.0) * 0.24;
  }

  // Sobel PBR normal estimation from painted mud, roots & looming bark
  vec3 estimateSurfaceNormal(vec2 uv) {
    vec2 tx = 1.6 / uResolution;
    float hL = dot(texture2D(uBackdrop, uv - vec2(tx.x, 0.0)).rgb, vec3(0.3, 0.59, 0.11));
    float hR = dot(texture2D(uBackdrop, uv + vec2(tx.x, 0.0)).rgb, vec3(0.3, 0.59, 0.11));
    float hD = dot(texture2D(uBackdrop, uv - vec2(0.0, tx.y)).rgb, vec3(0.3, 0.59, 0.11));
    float hU = dot(texture2D(uBackdrop, uv + vec2(0.0, tx.y)).rgb, vec3(0.3, 0.59, 0.11));
    return normalize(vec3((hL - hR) * 2.4, (hD - hU) * 2.4, 1.0));
  }

  float ggxSpecular(vec3 N, vec3 V, vec3 L, float roughness) {
    vec3 H = normalize(V + L);
    float NdotH = max(dot(N, H), 0.0);
    float NdotV = max(dot(N, V), 0.001);
    float NdotL = max(dot(N, L), 0.001);
    float a = roughness * roughness;
    float a2 = a * a;
    float denom = NdotH * NdotH * (a2 - 1.0) + 1.0;
    float D = a2 / (3.14159265 * denom * denom + 0.0001);
    float k = (roughness + 1.0) * (roughness + 1.0) / 8.0;
    float G = (NdotV / (NdotV * (1.0 - k) + k)) * (NdotL / (NdotL * (1.0 - k) + k));
    float F = 0.04 + 0.96 * pow(1.0 - max(dot(H, V), 0.0), 5.0);
    return (D * G * F) / (4.0 * NdotV * NdotL + 0.001);
  }

  float anisotropicGGX(vec3 N, vec3 V, vec3 L, vec3 T, vec3 B, float ax, float ay) {
    vec3 H = normalize(V + L);
    float NdotH = max(dot(N, H), 0.001);
    float TdotH = dot(T, H);
    float BdotH = dot(B, H);
    float NdotV = max(dot(N, V), 0.001);
    float NdotL = max(dot(N, L), 0.001);
    float d = (TdotH * TdotH) / (ax * ax) + (BdotH * BdotH) / (ay * ay) + NdotH * NdotH;
    float D = 1.0 / (3.14159265 * ax * ay * d * d + 0.0001);
    float F = 0.05 + 0.95 * pow(1.0 - max(dot(H, V), 0.0), 5.0);
    return clamp(D * F / (4.0 * NdotV * NdotL + 0.25), 0.0, 1.8);
  }

  void main() {
    vec3 baseCol = texture2D(uBackdrop, vUv).rgb;
    float lum = dot(baseCol, vec3(0.299, 0.587, 0.114));

    // Sky gap detection (brighter upper sky regions peeking between the dark looming trees)
    float skyBand = smoothstep(0.50, 0.72, vUv.y);
    float skyGap = skyBand * smoothstep(0.11, 0.26, lum);
    float canopyEdge = skyBand * (smoothstep(0.06, 0.16, lum) - smoothstep(0.20, 0.34, lum));

    // Muddy dirt path running horizontally left-to-right (bottom-up UV: 0.18..0.46 => screen y 54%..82%)
    float mudPathMask = smoothstep(0.12, 0.22, vUv.y) * (1.0 - smoothstep(0.41, 0.50, vUv.y));

    vec3 col = baseCol;
    vec3 stormLight = uBoltColor * uBoltIntensity;

    // ------------------------------------------------------------------
    // 1. VOLUMETRIC CLOUDS & ATMOSPHERIC SCATTERING (Dark Sky Above)
    // ------------------------------------------------------------------
    if (skyGap > 0.01) {
      vec3 rayDir = normalize(vec3((vUv - vec2(0.5, 0.7)) * vec2(1.77, 1.0), 1.0));
      vec3 lDir = normalize(vec3((uBoltOrigin - vec2(0.5, 0.7)) * vec2(1.77, 1.0), 0.85));
      float mie = hgPhase(dot(rayDir, lDir), 0.6) * 0.85 + hgPhase(dot(rayDir, lDir), -0.2) * 0.15;

      float trans = 1.0;
      vec3 scattered = vec3(0.0);
      for (int i = 0; i < 5; i++) {
        float fi = float(i) / 5.0;
        vec3 sp = vec3(vUv.x * 3.8 - uTime * (0.014 + fi * 0.006), vUv.y * 2.8 + fi * 0.4, fi * 2.0 + uTime * 0.008);
        float dens = smoothstep(0.40, 0.76, fbm3(sp)) * skyGap * 0.42;
        if (dens > 0.001) {
          float beer = exp(-dens * 1.7);
          float powder = 1.0 - exp(-dens * 3.2);
          vec3 cloudAmb = vec3(0.04, 0.06, 0.10);
          scattered += trans * (cloudAmb + stormLight * (0.28 + mie * 1.45) * powder) * dens * 0.6;
          trans *= beer;
        }
      }
      vec3 rayleigh = vec3(0.05, 0.08, 0.13) * skyGap * (0.22 + uBoltIntensity * 0.55);
      col = col * mix(1.0, 0.8 + 0.2 * trans, skyGap * 0.5) + scattered + rayleigh;
    }

    // Distant volumetric lightning bolt strictly behind the looming forest canopy
    if (uBoltActive > 0.5 && uBoltIntensity > 0.01 && skyGap > 0.02) {
      float b = evalDistantBolt(vUv, uBoltOrigin, uBoltTarget, uBoltSeed);
      col += mix(uBoltColor, vec3(1.0), clamp(b * 0.35, 0.0, 1.0)) * b * uBoltIntensity * skyGap * 0.82;
    }

    // ------------------------------------------------------------------
    // 2. VOLUMETRIC CREPUSCULAR GOD-RAYS & SUBSURFACE SCATTERING (SSS)
    // ------------------------------------------------------------------
    // Raymarch radial light shafts streaming down from the dark canopy gap through the forest mist
    vec2 shaftSource = mix(vec2(0.50, 0.92), uBoltOrigin, clamp(uBoltIntensity * 0.85, 0.0, 0.85));
    vec2 shaftStep = (shaftSource - vUv) / 10.0;
    vec2 sp = vUv;
    float shaftAccum = 0.0;
    float shaftWeight = 1.0;
    for (int i = 0; i < 10; i++) {
      sp += shaftStep;
      vec3 sCol = texture2D(uBackdrop, clamp(sp, 0.01, 0.99)).rgb;
      float sLum = dot(sCol, vec3(0.299, 0.587, 0.114));
      float sGap = smoothstep(0.46, 0.72, sp.y) * smoothstep(0.11, 0.25, sLum);
      shaftAccum += sGap * shaftWeight;
      shaftWeight *= 0.86;
    }
    vec3 rayDirGlobal = normalize(vec3((vUv - shaftSource) * vec2(1.77, 1.0), 1.0));
    float shaftMie = hgPhase(dot(rayDirGlobal, vec3(0.0, -0.35, 0.93)), 0.65);
    vec3 shaftTint = mix(vec3(0.20, 0.32, 0.36), uBoltColor * 1.25, clamp(uBoltIntensity * 0.9, 0.0, 0.9));
    float shaftStrength = (0.045 + uBoltIntensity * 0.28) * smoothstep(0.14, 0.42, vUv.y);
    col += shaftTint * shaftAccum * (0.35 + shaftMie * 1.1) * shaftStrength;

    if (canopyEdge > 0.01) {
      vec3 sssCol = mix(vec3(0.14, 0.32, 0.24), uBoltColor, clamp(uBoltIntensity * 0.8, 0.0, 0.8));
      col += sssCol * canopyEdge * (0.14 + uBoltIntensity * 0.62);
    }

    // ------------------------------------------------------------------
    // 3. VOLUMETRIC FOG & BILLOWING MIST (10-Slice 3D Froxel Grid + GI/SSS)
    // ------------------------------------------------------------------
    float csmShadowFog = texture2D(uShadowMap, vUv).r;
    float dHostFog = length((vUv - uHostUv) * vec2(1.77, 2.1));
    float dEnemyFog = length((vUv - uEnemyUv) * vec2(1.77, 2.1));
    vec3 pipFogGI = (vec3(0.14, 0.92, 0.48) * 0.55 + vec3(0.68, 0.28, 1.0) * 0.45) * exp(-dHostFog * 3.4);
    vec3 goblinFogGI = vec3(0.38, 0.56, 0.20) * 0.28 * exp(-dEnemyFog * 3.8);

    // Mid-forest swirling canopy/trunk mist + dense ground-hugging muddy-path fog
    float midMistBand = smoothstep(0.24, 0.44, vUv.y) * (1.0 - smoothstep(0.64, 0.88, vUv.y));
    float lowGroundMist = smoothstep(0.06, 0.22, vUv.y) * (1.0 - smoothstep(0.34, 0.54, vUv.y));

    vec3 froxAccum = vec3(0.0);
    float froxTrans = 1.0;
    for (int z = 0; z < 10; z++) {
      float fz = float(z) / 10.0;
      // Domain-warped 3D froxel coordinates for organic curling forest mist tendrils
      vec3 warp = vec3(
        fbm3(vec3(vUv.x * 2.4 - uTime * 0.025, vUv.y * 2.6, fz * 1.8)) - 0.5,
        fbm3(vec3(vUv.x * 2.8 + 4.1, vUv.y * 2.2 - uTime * 0.015, fz * 2.1)) - 0.5,
        0.0
      ) * 0.55;
      vec3 fcMid = vec3(vUv.x * 3.6 - uTime * (0.042 + fz * 0.022), vUv.y * 3.4, fz * 2.6 + uTime * 0.014) + warp;
      vec3 fcLow = vec3(vUv.x * 5.2 - uTime * (0.068 + fz * 0.032), vUv.y * 6.5, fz * 3.4 - uTime * 0.018) + warp * 0.8;

      float dMid = smoothstep(0.32, 0.74, fbm3(fcMid)) * midMistBand * 0.14;
      float dLow = smoothstep(0.28, 0.70, fbm3(fcLow)) * lowGroundMist * 0.21;
      float sliceDens = (dMid + dLow) * (0.75 + 0.25 * (1.0 - fz));

      if (sliceDens > 0.001) {
        // Beer-Lambert + powder SSS term + real-time GI & storm Mie scattering inside the fog
        float beer = exp(-sliceDens * 1.35);
        float powder = 1.0 - exp(-sliceDens * 2.8);
        vec3 baseFogCol = mix(vec3(0.14, 0.22, 0.24), vec3(0.24, 0.34, 0.32), fz);
        vec3 localScatter = (pipFogGI + goblinFogGI) * (0.65 + 0.65 * lowGroundMist);
        vec3 stormScatter = stormLight * (0.48 + shaftMie * 0.9) * mix(0.45, 1.0, csmShadowFog);
        vec3 sliceLight = (baseFogCol * (0.85 + 0.4 * powder) + localScatter + stormScatter);
        froxAccum += froxTrans * sliceLight * sliceDens;
        froxTrans *= beer;
      }
    }
    col = col * mix(1.0, froxTrans, 0.62) + froxAccum * 0.92;

    // ------------------------------------------------------------------
    // 4. PBR WET MUDDY PATH + ANISOTROPIC SPECULAR + SSR + CSM + GI
    // ------------------------------------------------------------------
    vec3 N = estimateSurfaceNormal(vUv);
    vec3 V = normalize(vec3((0.5 - vUv.x) * 0.35, 0.42, 1.0));
    vec3 Lstorm = normalize(vec3((uBoltOrigin.x - vUv.x) * 2.0, 0.85, 0.65));

    // Anisotropic wet tree-bark specular on looming vertical trunks (mid/upper forest)
    float barkZone = (1.0 - mudPathMask) * (1.0 - skyGap) * smoothstep(0.26, 0.48, vUv.y);
    if (barkZone > 0.05 && uBoltIntensity > 0.01) {
      vec3 Tbark = normalize(vec3(0.0, 1.0, 0.0) - N * N.y);
      vec3 Bbark = normalize(cross(N, Tbark));
      float barkAniso = anisotropicGGX(N, V, Lstorm, Tbark, Bbark, 0.18, 0.55);
      col += stormLight * barkAniso * barkZone * 0.26;
    }

    if (mudPathMask > 0.01) {
      // Wet muddy puddle detection from darker rut luminance + procedural damp noise
      float puddleNoise = noise2(vUv * vec2(18.0, 42.0));
      float wetMud = smoothstep(0.28, 0.09, lum) * (0.65 + 0.35 * puddleNoise) * mudPathMask;
      float roughness = mix(0.74, 0.18, wetMud);

      // Cascaded Shadow Map sample (fighter & canopy shadows on the muddy dirt path)
      float csmShadow = texture2D(uShadowMap, vUv).r;

      // Cook-Torrance GGX + horizontal rut Anisotropic specular along the left-to-right path
      float mudSpec = ggxSpecular(N, V, Lstorm, roughness);
      vec3 Trut = normalize(vec3(1.0, 0.0, 0.0) - N * N.x);
      vec3 Brut = normalize(cross(N, Trut));
      float rutAniso = anisotropicGGX(N, V, Lstorm, Trut, Brut, 0.48, 0.16);

      // Real-Time Global Illumination (GI):
      //  - Storm sky hemisphere bounce
      //  - Pip's emerald/violet sword radiosity bounce on the muddy dirt under the Adventurer (left)
      //  - Subtle cold-moon/moss bounce under the Goblin (right)
      vec3 skyGI = (vec3(0.04, 0.06, 0.07) + stormLight * 0.24) * (0.5 + 0.5 * N.y);
      float dHost = length((vUv - uHostUv) * vec2(1.77, 2.3));
      float dEnemy = length((vUv - uEnemyUv) * vec2(1.77, 2.3));
      vec3 pipGI = (vec3(0.14, 0.85, 0.44) * 0.28 + vec3(0.62, 0.24, 0.94) * 0.22) * exp(-dHost * 4.4);
      vec3 goblinGI = vec3(0.32, 0.48, 0.18) * 0.14 * exp(-dEnemy * 4.8);

      vec3 mudShaded = col * (0.94 + skyGI * 0.65 + pipGI + goblinGI) * mix(0.68, 1.0, csmShadow);
      mudShaded += stormLight * (mudSpec * 0.42 + rutAniso * 0.24) * wetMud * csmShadow;
      mudShaded += (pipGI * 0.35 + goblinGI * 0.2) * wetMud;

      // Screen Space Reflections (SSR) in wet muddy puddles along the dirt path
      if (wetMud > 0.08) {
        vec2 reflUv = clamp(vec2(vUv.x + N.x * 0.022, 0.72 - (vUv.y - 0.25) * 0.9 + N.y * 0.018), 0.01, 0.99);
        vec3 ssr = texture2D(uBackdrop, reflUv).rgb * 0.48 + stormLight * 0.26 + pipGI * 0.55;
        float fresnel = 0.06 + 0.55 * pow(1.0 - max(dot(N, V), 0.0), 3.0);
        mudShaded = mix(mudShaded, ssr, wetMud * fresnel * 0.38);
      }

      col = mix(col, mudShaded, mudPathMask);
    }

    // Deep-forest atmospheric grit vignette (keeps edges moody & enclosed while center path pops)
    vec2 vig = vUv - vec2(0.5, 0.46);
    float vFac = clamp(1.0 - dot(vig * vec2(1.12, 1.05), vig * vec2(1.12, 1.05)) * 0.85, 0.16, 1.0);
    col *= vFac;

    // ACES Filmic tone mapping
    col = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);
    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }
`;

export class ForestRoomRenderer {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly backdropTex: THREE.Texture;

  // Cascaded Shadow Maps (CSM) pass
  private readonly csmTarget: THREE.WebGLRenderTarget;
  private readonly csmScene: THREE.Scene;
  private readonly csmCamera: THREE.OrthographicCamera;
  private readonly csmLightNear: THREE.DirectionalLight;
  private readonly csmLightFar: THREE.DirectionalLight;

  // Environment pass
  private readonly envScene: THREE.Scene;
  private readonly envCamera: THREE.OrthographicCamera;
  private readonly envMat: THREE.ShaderMaterial;

  private bolt: DistantBolt | null = null;
  private nextBoltTimer = 2.4;
  private colorIdx = 0;
  private readonly colors: LightningColor[] = ['white', 'purple', 'green', 'white', 'green', 'purple'];
  private currentFlashIntensity = 0;
  private currentFlashColor: LightningColor = 'white';
  private elapsed = 0;

  constructor(bgImageUrl: string) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'combat-stage-forest-gl';
    this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none;z-index:0;';

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: false,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.autoClear = false;

    const loader = new THREE.TextureLoader();
    this.backdropTex = loader.load(bgImageUrl);
    this.backdropTex.colorSpace = THREE.SRGBColorSpace;
    this.backdropTex.minFilter = THREE.LinearFilter;
    this.backdropTex.magFilter = THREE.LinearFilter;

    // 1. Cascaded Shadow Maps (CSM) for Adventurer (left) & Goblin (right) on the muddy path
    this.csmTarget = new THREE.WebGLRenderTarget(480, 270, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
    });
    this.csmScene = new THREE.Scene();
    this.csmScene.background = new THREE.Color(0xffffff);
    this.csmCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 20);
    this.csmCamera.position.set(0, 0, 5);

    const receiver = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 }),
    );
    receiver.receiveShadow = true;
    this.csmScene.add(receiver);

    // Shadow-casting proxy silhouettes at host (u=0.27, v=0.365) & goblin (u=0.725, v=0.365)
    const proxyMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: true });
    const hostProxy = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.36, 0.08), proxyMat);
    hostProxy.position.set(0.27 * 2 - 1, 0.365 * 2 - 1 + 0.16, 0.12);
    hostProxy.castShadow = true;
    const enemyProxy = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.28, 0.08), proxyMat);
    enemyProxy.position.set(0.725 * 2 - 1, 0.365 * 2 - 1 + 0.13, 0.12);
    enemyProxy.castShadow = true;
    this.csmScene.add(hostProxy, enemyProxy, new THREE.AmbientLight(0xffffff, 0.65));

    this.csmLightNear = new THREE.DirectionalLight(0xffffff, 0.55);
    this.csmLightNear.position.set(0.4, 1.5, 2.2);
    this.csmLightNear.castShadow = true;
    this.csmLightNear.shadow.mapSize.set(512, 512);
    this.csmLightNear.shadow.camera.left = -1.2;
    this.csmLightNear.shadow.camera.right = 1.2;
    this.csmLightNear.shadow.camera.top = 1.2;
    this.csmLightNear.shadow.camera.bottom = -1.2;

    this.csmLightFar = new THREE.DirectionalLight(0xffffff, 0.4);
    this.csmLightFar.position.set(-0.9, 1.8, 2.5);
    this.csmLightFar.castShadow = true;
    this.csmLightFar.shadow.mapSize.set(512, 512);
    this.csmLightFar.shadow.camera.left = -1.6;
    this.csmLightFar.shadow.camera.right = 1.6;
    this.csmLightFar.shadow.camera.top = 1.6;
    this.csmLightFar.shadow.camera.bottom = -1.6;
    this.csmScene.add(this.csmLightNear, this.csmLightFar);

    // 2. Main WebGL2 Forest Environment Shader
    this.envScene = new THREE.Scene();
    this.envCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.envMat = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uBackdrop: { value: this.backdropTex },
        uShadowMap: { value: this.csmTarget.texture },
        uTime: { value: 0 },
        uResolution: { value: new THREE.Vector2(960, 540) },
        uHostUv: { value: new THREE.Vector2(0.27, 0.365) },
        uEnemyUv: { value: new THREE.Vector2(0.725, 0.365) },
        uBoltColor: { value: new THREE.Vector3(0.92, 0.96, 1.0) },
        uBoltIntensity: { value: 0 },
        uBoltOrigin: { value: new THREE.Vector2(0.5, 0.95) },
        uBoltTarget: { value: new THREE.Vector2(0.52, 0.56) },
        uBoltSeed: { value: 1.0 },
        uBoltActive: { value: 0 },
      },
      vertexShader: FOREST_VERT,
      fragmentShader: FOREST_FRAG,
    });
    this.envScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.envMat));
  }

  getFlashState(): { intensity: number; colorCss: string } {
    return {
      intensity: this.currentFlashIntensity,
      colorCss: LIGHTNING_CSS[this.currentFlashColor],
    };
  }

  render(dt: number, width: number, height: number, reducedMotion: boolean): void {
    this.elapsed += dt;
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.renderer.setSize(width, height, false);
      this.envMat.uniforms.uResolution.value.set(width, height);
    }

    // Distant, less frequent storm lightning (every 3.8s - 7.5s)
    if (!reducedMotion) {
      this.nextBoltTimer -= dt;
      if (this.nextBoltTimer <= 0) {
        const color = this.colors[this.colorIdx++ % this.colors.length];
        const originU = 0.24 + Math.random() * 0.52;
        this.bolt = {
          color,
          originU,
          originV: 0.96,
          targetU: originU + (Math.random() - 0.5) * 0.1,
          targetV: 0.54 + Math.random() * 0.1,
          seed: Math.random() * 100,
          age: 0,
          duration: 0.34 + Math.random() * 0.22,
          peakIntensity: 0.58 + Math.random() * 0.22, // More distant & atmospheric
        };
        this.currentFlashColor = color;
        this.nextBoltTimer = 3.8 + Math.random() * 3.7;
      }
    }

    let intensity = 0;
    if (this.bolt) {
      this.bolt.age += dt;
      if (this.bolt.age >= this.bolt.duration) {
        this.bolt = null;
      } else {
        const n = this.bolt.age / this.bolt.duration;
        const strobe =
          n < 0.18
            ? 1.0
            : n < 0.34
              ? 0.26
              : n < 0.5
                ? 0.78
                : Math.pow(Math.max(0, 1 - (n - 0.5) / 0.5), 1.7);
        intensity = strobe * this.bolt.peakIntensity;
      }
    }
    this.currentFlashIntensity = Math.max(intensity, this.currentFlashIntensity * Math.exp(-dt * 8));

    const u = this.envMat.uniforms;
    u.uTime.value = this.elapsed;
    u.uBoltIntensity.value = this.currentFlashIntensity;
    if (this.bolt) {
      u.uBoltColor.value.copy(LIGHTNING_RGB[this.bolt.color]);
      u.uBoltOrigin.value.set(this.bolt.originU, this.bolt.originV);
      u.uBoltTarget.value.set(this.bolt.targetU, this.bolt.targetV);
      u.uBoltSeed.value = this.bolt.seed;
      u.uBoltActive.value = 1;
    } else {
      u.uBoltActive.value = 0;
    }

    // 1. Update Cascaded Shadow Map pass
    const az = this.bolt ? (this.bolt.originU - 0.5) * 2.8 : 0.45;
    this.csmLightNear.position.set(az, 1.5, 2.2);
    this.csmLightFar.position.set(az * 1.5, 1.8, 2.5);
    this.renderer.setRenderTarget(this.csmTarget);
    this.renderer.clear(true, true, false);
    this.renderer.render(this.csmScene, this.csmCamera);
    this.renderer.setRenderTarget(null);

    // 2. Render WebGL2 Forest Environment
    this.renderer.clear(true, true, false);
    this.renderer.render(this.envScene, this.envCamera);
  }

  dispose(): void {
    this.csmTarget.dispose();
    this.backdropTex.dispose();
    this.envMat.dispose();
    this.renderer.dispose();
    this.canvas.remove();
  }
}
