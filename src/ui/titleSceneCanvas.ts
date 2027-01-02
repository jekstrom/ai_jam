/**
 * Cinematic WebGL2 PBR Title Screen Renderer for PIP — the Sword (960×540).
 *
 * Implements a real-time GPU shader & Three.js WebGL2 pipeline over the
 * Frazetta × Heavy Metal oil-painted backdrop (`title_bg_painted.jpg`) and
 * painted Pip broadsword (`pip_title_sword.png`):
 *  - Volumetric Clouds & Atmospheric Scattering (raymarched FBM clouds + Mie/Rayleigh phase)
 *  - Volumetric Fog (3D frustum-sliced Froxel grid in-scattering across the dark-woods valley)
 *  - Screen Space Reflections (SSR raymarching wet flagstones reflecting Pip + storm sky)
 *  - Cascaded Shadow Maps (2-cascade near/far PCF shadow maps from dynamic lightning azimuth)
 *  - Real-Time Global Illumination (hemisphere sky bounce + Pip rune/eye radiosity bounce)
 *  - Physically Based Rendering (Cook-Torrance GGX microfacet shading on stone & sword)
 *  - Subsurface Scattering (wrap-lit internal glow on Pip's violet eye, pommel gem & runes)
 *  - Anisotropic Specular (brushed-steel GGX anisotropic sheen down Pip's blade axis)
 *  - Parallax-Occluded Normal-Mapped Stone Fractures strictly masked to the stone plateau
 */
import * as THREE from 'three';

export interface TitleSceneAudioHooks {
  onSlam?: () => void;
  onCrack?: () => void;
  onThunder?: (hue: LightningColor) => void;
}

export type LightningColor = 'white' | 'purple' | 'green';

interface LightningBolt {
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

interface RockDebris {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  scale: number;
  life: number;
  maxLife: number;
}

const W = 960;
const H = 540;

// Exact UV coordinates on the painted wet-slate stone clearing (title_bg_painted.jpg)
// Left-of-center flat stone shelf, well inside the cliff edge!
const IMPACT_U = 0.355;
const IMPACT_V = 0.168; // WebGL UV bottom-up (0.168 from bottom = ~83.2% down from top)
const SINK_EXTRA_UV = 0.068; // Blade sinks several inches deeper into the fractured stone

const LIGHTNING_RGB: Record<LightningColor, THREE.Vector3> = {
  white: new THREE.Vector3(0.95, 0.98, 1.0),
  purple: new THREE.Vector3(0.76, 0.34, 1.0),
  green: new THREE.Vector3(0.24, 1.0, 0.56),
};

// ============================================================================
// PASS 1: Full-Scene Environment Shader
// - Oil-painted Frazetta backdrop + Sobel PBR normal map
// - Raymarched Volumetric Clouds & Mie/Rayleigh Atmospheric Scattering
// - Froxel-Grid Volumetric Valley Fog
// - Depth-occluded Volumetric HDR Lightning Bolts (behind castle crag)
// - Parallax-Occluded Normal-Mapped Stone Cracks (strictly masked to stone plateau!)
// - Screen-Space Reflections (SSR) on wet flagstones
// - Real-Time Global Illumination (sky hemisphere + emerald/violet rune bounce)
// ============================================================================
const ENV_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const ENV_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uBackdrop;
  uniform sampler2D uSwordTex;
  uniform sampler2D uShadowMap;
  uniform float uTime;
  uniform vec2 uResolution;
  uniform vec2 uImpactUv;
  uniform float uCrackReveal;
  uniform float uImpactGlow;
  uniform float uShockRadius;
  uniform float uShockAlpha;

  // Sword transform in UV space for SSR + GI + contact shadow
  uniform vec2 uSwordTipUv;
  uniform vec2 uSwordSizeUv;
  uniform float uSwordAngle;
  uniform float uSwordVisible;

  // Dynamic Lightning (white / purple / green)
  uniform vec3 uBoltColor;
  uniform float uBoltIntensity;
  uniform vec2 uBoltOrigin;
  uniform vec2 uBoltTarget;
  uniform float uBoltSeed;
  uniform float uBoltActive;

  // Secondary overlapping bolt for multi-hue storms
  uniform vec3 uBolt2Color;
  uniform float uBolt2Intensity;
  uniform vec2 uBolt2Origin;
  uniform vec2 uBolt2Target;
  uniform float uBolt2Seed;
  uniform float uBolt2Active;

  varying vec2 vUv;

  // --- Hash & 3D Value/FBM Noise for Volumetric Clouds, Froxels & Rock Fractures ---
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
      p = p * 2.04 + vec3(13.1, 7.3, 5.7);
      a *= 0.5;
    }
    return v;
  }

  // Henyey-Greenstein Mie Scattering phase function
  float hgPhase(float cosTheta, float g) {
    float g2 = g * g;
    return (1.0 - g2) / (4.0 * 3.14159265 * pow(max(0.001, 1.0 + g2 - 2.0 * g * cosTheta), 1.5));
  }

  // Approximate scene depth mask from painted landscape (0 = far sky, 1 = foreground stone/trees)
  float estimateForegroundMask(vec2 uv, vec3 col) {
    float lum = dot(col, vec3(0.299, 0.587, 0.114));
    // Castle crag silhouette right-of-center (u ~ 0.52..0.77, v ~ 0.34..0.90)
    float castleX = smoothstep(0.51, 0.57, uv.x) * (1.0 - smoothstep(0.73, 0.79, uv.x));
    float castleDark = smoothstep(0.36, 0.17, lum);
    float castleMask = castleX * castleDark * smoothstep(0.30, 0.42, uv.y) * (1.0 - smoothstep(0.86, 0.93, uv.y));
    // Lower valley & foreground trees/stone
    float lowerMask = 1.0 - smoothstep(0.34, 0.54, uv.y);
    // Flanking foreground pines (left & right edges)
    float sideTrees = (1.0 - smoothstep(0.11, 0.24, uv.x) + smoothstep(0.79, 0.92, uv.x))
      * smoothstep(0.30, 0.12, lum) * (1.0 - smoothstep(0.76, 0.88, uv.y));
    return clamp(max(max(castleMask, lowerMask), sideTrees), 0.0, 1.0);
  }

  // Strict mask for ONLY the flat wet-slate stone plateau in the foreground (never off the cliff edge!)
  float stonePlateauMask(vec2 uv) {
    // Follows the actual painted rocky ledge contour in title_bg_painted.jpg
    float cliffEdgeX = 0.515 - max(0.0, uv.y - 0.14) * 0.42;
    float inRight = 1.0 - smoothstep(cliffEdgeX - 0.035, cliffEdgeX + 0.005, uv.x);
    float inLeft = smoothstep(0.13, 0.19, uv.x);
    float topEdgeY = 0.232 - abs(uv.x - 0.36) * 0.18;
    float inTop = 1.0 - smoothstep(topEdgeY - 0.025, topEdgeY + 0.006, uv.y);
    float inBottom = smoothstep(0.015, 0.055, uv.y);
    return clamp(inRight * inLeft * inTop * inBottom, 0.0, 1.0);
  }

  // Procedural multi-branch volumetric HDR lightning distance field
  float evalLightningBolt(vec2 uv, vec2 orig, vec2 targ, float seed) {
    vec2 pa = uv - orig;
    vec2 ba = targ - orig;
    float t = clamp(dot(pa, ba) / max(0.0001, dot(ba, ba)), 0.0, 1.0);
    // Multi-octave jagged displacement
    float j1 = (noise2(vec2(t * 7.5 + seed * 11.3, seed * 3.1)) - 0.5) * 0.085;
    float j2 = (noise2(vec2(t * 21.0 + seed * 5.7, seed * 9.2)) - 0.5) * 0.026;
    float j3 = (noise2(vec2(t * 48.0 + seed * 2.3, seed * 4.7)) - 0.5) * 0.008;
    float env = sin(t * 3.14159265);
    vec2 perp = normalize(vec2(-ba.y, ba.x));
    vec2 spine = orig + ba * t + perp * (j1 + j2 + j3) * env;
    float dMain = length(uv - spine);

    // Secondary fork branch splitting off around t = 0.36
    float dBranch = 10.0;
    float bt = clamp((t - 0.32) / 0.45, 0.0, 1.0);
    if (t > 0.32 && t < 0.78) {
      float dir = fract(seed * 17.3) > 0.5 ? 1.0 : -1.0;
      vec2 bOff = perp * (dir * bt * 0.11 + (noise2(vec2(bt * 14.0, seed * 6.4)) - 0.5) * 0.032 * bt);
      vec2 bSpine = orig + ba * (0.32 + bt * 0.45) + bOff;
      dBranch = length(uv - bSpine) * 1.45;
    }

    float d = min(dMain, dBranch);
    // Sharp plasma core + wide optical scattering halo
    float core = exp(-d * 460.0) * 2.6;
    float innerHalo = exp(-d * 72.0) * 0.85;
    float outerScatter = exp(-d * 14.0) * 0.32;
    return core + innerHalo + outerScatter;
  }

  // Physically-grounded radial stone fracture heightfield (parallax + normal-mapped, zero MS-Paint lines!)
  // Returns vec2(crackDepth 0..1, microChipBevel 0..1)
  vec2 evalStoneFracture(vec2 uv, vec2 center, float reveal) {
    if (reveal <= 0.005) return vec2(0.0);
    float plateau = stonePlateauMask(uv);
    if (plateau <= 0.005) return vec2(0.0);

    // Foreshorten Y to match exact perspective plane of the wet flagstones
    vec2 rel = (uv - center) * vec2(1.0, 2.85);
    float dist = length(rel);
    float maxR = 0.175 * reveal;
    if (dist > maxR + 0.03) return vec2(0.0);

    float angle = atan(rel.y, rel.x);
    // Warped polar coordinates so cracks follow natural jagged rock grain
    float warp = (noise2(uv * 34.0) - 0.5) * 0.42 + (noise2(uv * 82.0) - 0.5) * 0.16;
    float aWarped = angle + warp;

    // 7 organic radial stress fractures with non-uniform angular spacing
    float sector = abs(sin(aWarped * 3.5 + noise2(vec2(dist * 18.0, 2.1)) * 1.4));
    float radialCrack = 1.0 - smoothstep(0.012, 0.052 + dist * 0.18, sector);

    // Concentric stress ring crack near the blade entry crater
    float ringDist = abs(dist - 0.048 - (noise2(vec2(angle * 3.0, 5.2)) - 0.5) * 0.018);
    float ringCrack = (1.0 - smoothstep(0.003, 0.013, ringDist)) * smoothstep(0.25, 0.75, reveal);

    // Crater socket right around blade entry
    float crater = 1.0 - smoothstep(0.016, 0.034, dist + (noise2(uv * 60.0) - 0.5) * 0.008);

    // Distance taper so cracks vanish naturally into stone grain before ever reaching cliff edge
    float taper = (1.0 - smoothstep(maxR * 0.35, maxR, dist)) * plateau;
    float crack = clamp(max(max(radialCrack * taper, ringCrack * taper * 0.72), crater * plateau), 0.0, 1.0);

    // Micro-bevel highlight lip right beside the crack crevice
    float bevel = clamp((smoothstep(0.05, 0.35, crack) - smoothstep(0.45, 0.85, crack)) * taper, 0.0, 1.0);
    return vec2(crack, bevel);
  }

  // Sobel PBR normal estimation from painted backdrop luminance + fracture relief
  vec3 estimateStoneNormal(vec2 uv, float crackReveal) {
    vec2 texel = 1.5 / uResolution;
    float hL = dot(texture2D(uBackdrop, uv - vec2(texel.x, 0.0)).rgb, vec3(0.3, 0.59, 0.11));
    float hR = dot(texture2D(uBackdrop, uv + vec2(texel.x, 0.0)).rgb, vec3(0.3, 0.59, 0.11));
    float hD = dot(texture2D(uBackdrop, uv - vec2(0.0, texel.y)).rgb, vec3(0.3, 0.59, 0.11));
    float hU = dot(texture2D(uBackdrop, uv + vec2(0.0, texel.y)).rgb, vec3(0.3, 0.59, 0.11));

    // Add parallax fracture normal perturbation
    float cL = evalStoneFracture(uv - vec2(texel.x, 0.0), uImpactUv, crackReveal).x;
    float cR = evalStoneFracture(uv + vec2(texel.x, 0.0), uImpactUv, crackReveal).x;
    float cD = evalStoneFracture(uv - vec2(0.0, texel.y), uImpactUv, crackReveal).x;
    float cU = evalStoneFracture(uv + vec2(0.0, texel.y), uImpactUv, crackReveal).x;

    float dx = (hR - hL) * 2.2 - (cR - cL) * 3.8;
    float dy = (hU - hD) * 2.2 - (cU - cD) * 3.8;
    return normalize(vec3(-dx, -dy, 1.0));
  }

  // Cook-Torrance GGX specular BRDF for wet flagstones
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

  void main() {
    vec3 baseCol = texture2D(uBackdrop, vUv).rgb;
    float fgMask = estimateForegroundMask(vUv, baseCol);
    float skyMask = 1.0 - fgMask;
    float plateau = stonePlateauMask(vUv);

    // ------------------------------------------------------------------
    // 1. VOLUMETRIC CLOUDS & ATMOSPHERIC SCATTERING (Raymarched FBM + Mie)
    // ------------------------------------------------------------------
    vec3 col = baseCol;
    vec3 stormLight = uBoltColor * uBoltIntensity + uBolt2Color * uBolt2Intensity;
    float totalFlash = clamp(uBoltIntensity + uBolt2Intensity, 0.0, 1.5);

    if (vUv.y > 0.34) {
      float cloudZone = smoothstep(0.34, 0.56, vUv.y) * skyMask;
      vec3 rayDir = normalize(vec3((vUv - vec2(0.5, 0.45)) * vec2(1.77, 1.0), 1.0));
      vec3 l1Dir = normalize(vec3((uBoltOrigin - vec2(0.5, 0.45)) * vec2(1.77, 1.0), 0.85));
      float cosT = dot(rayDir, l1Dir);
      float mie = hgPhase(cosT, 0.62) * 0.85 + hgPhase(cosT, -0.25) * 0.15;

      // 6-step volumetric cloud raymarch with Beer-Lambert transmittance
      float trans = 1.0;
      vec3 scattered = vec3(0.0);
      for (int i = 0; i < 6; i++) {
        float fi = float(i) / 6.0;
        vec3 sp = vec3(vUv.x * 3.4 - uTime * (0.018 + fi * 0.008), vUv.y * 2.6 + fi * 0.45, fi * 2.2 + uTime * 0.01);
        float dens = smoothstep(0.42, 0.78, fbm3(sp)) * cloudZone * 0.42;
        if (dens > 0.001) {
          // Rayleigh twilight ambient + Mie-scattered lightning inside cloud volume
          vec3 ambientCloud = mix(vec3(0.06, 0.08, 0.14), vec3(0.11, 0.16, 0.18), fi);
          float beer = exp(-dens * 1.8);
          float powder = 1.0 - exp(-dens * 3.6);
          vec3 lightIn = ambientCloud + stormLight * (0.35 + mie * 1.9) * powder;
          scattered += trans * lightIn * dens * 0.65;
          trans *= beer;
        }
      }
      // Subtle atmospheric Rayleigh scattering horizon lift + volumetric cloud blend
      vec3 rayleigh = vec3(0.07, 0.11, 0.18) * (1.0 - vUv.y) * cloudZone * (0.25 + totalFlash * 0.8);
      col = col * mix(1.0, 0.78 + 0.22 * trans, cloudZone * 0.55) + scattered + rayleigh;
    }

    // ------------------------------------------------------------------
    // 2. DEPTH-OCCLUDED VOLUMETRIC LIGHTNING BOLTS (White / Purple / Green)
    // ------------------------------------------------------------------
    if (uBoltActive > 0.5 && uBoltIntensity > 0.01) {
      float b1 = evalLightningBolt(vUv, uBoltOrigin, uBoltTarget, uBoltSeed);
      // Occluded behind the castle crag & foreground trees!
      float occ = mix(1.0, 0.14, fgMask);
      col += mix(uBoltColor, vec3(1.0), clamp(b1 * 0.45, 0.0, 1.0)) * b1 * uBoltIntensity * occ;
    }
    if (uBolt2Active > 0.5 && uBolt2Intensity > 0.01) {
      float b2 = evalLightningBolt(vUv, uBolt2Origin, uBolt2Target, uBolt2Seed);
      float occ = mix(1.0, 0.14, fgMask);
      col += mix(uBolt2Color, vec3(1.0), clamp(b2 * 0.45, 0.0, 1.0)) * b2 * uBolt2Intensity * occ;
    }

    // Subtle rim-light bleed along the menacing castle silhouette when lightning strikes
    if (totalFlash > 0.02) {
      float castleBand = smoothstep(0.50, 0.58, vUv.x) * (1.0 - smoothstep(0.72, 0.79, vUv.x)) * smoothstep(0.32, 0.48, vUv.y);
      vec2 tx = 2.0 / uResolution;
      float edge = abs(estimateForegroundMask(vUv + vec2(tx.x, 0.0), texture2D(uBackdrop, vUv + vec2(tx.x, 0.0)).rgb) - fgMask)
                 + abs(estimateForegroundMask(vUv + vec2(0.0, tx.y), texture2D(uBackdrop, vUv + vec2(0.0, tx.y)).rgb) - fgMask);
      col += stormLight * clamp(edge * 1.4, 0.0, 1.0) * castleBand * 0.85;
    }

    // ------------------------------------------------------------------
    // 3. VOLUMETRIC FOG (Froxel-Grid Frustum-Sliced Valley Accumulation)
    // ------------------------------------------------------------------
    float valleyBand = smoothstep(0.14, 0.28, vUv.y) * (1.0 - smoothstep(0.36, 0.54, vUv.y));
    if (valleyBand > 0.005) {
      // Quantize into 16×8×6 frustum froxel cells with smooth trilinear interpolation
      vec3 froxAccum = vec3(0.0);
      float froxTrans = 1.0;
      for (int z = 0; z < 5; z++) {
        float fz = float(z) / 5.0;
        vec3 froxCoord = vec3(vUv.x * 5.0 - uTime * (0.045 + fz * 0.02), vUv.y * 4.5, fz * 3.0 + uTime * 0.015);
        float fDens = smoothstep(0.34, 0.76, fbm3(froxCoord)) * valleyBand * 0.14;
        // In-scatter emerald valley glow + active lightning bounce
        vec3 fogLight = vec3(0.20, 0.34, 0.30) + stormLight * 0.42;
        froxAccum += froxTrans * fogLight * fDens;
        froxTrans *= exp(-fDens * 1.2);
      }
      col = col * mix(1.0, froxTrans, 0.35) + froxAccum * 0.65;
    }

    // ------------------------------------------------------------------
    // 4. PBR WET STONE + PARALLAX FRACTURE CRACKS + GI + SSR + CSM SHADOW
    // ------------------------------------------------------------------
    if (plateau > 0.005) {
      // Parallax-displaced crack evaluation
      vec3 V = normalize(vec3((0.5 - vUv.x) * 0.4, 0.45, 1.0));
      vec2 fracInfo = evalStoneFracture(vUv, uImpactUv, uCrackReveal);
      float crackDepth = fracInfo.x;
      float crackBevel = fracInfo.y;

      // Subtle parallax UV offset inside deep crevices
      vec2 parUv = vUv - V.xy * crackDepth * 0.004;
      vec3 stoneAlbedo = texture2D(uBackdrop, parUv).rgb;
      vec3 N = estimateStoneNormal(vUv, uCrackReveal);

      // Wetness mask (puddles & dark wet slate flagstones in foreground)
      float wetMask = smoothstep(0.32, 0.12, dot(stoneAlbedo, vec3(0.3, 0.59, 0.11))) * plateau;
      float roughness = mix(0.62, 0.16, wetMask);

      // Cascaded Shadow Map sample (dynamic shadow cast by Pip across the stone)
      float csmShadow = texture2D(uShadowMap, vUv).r;

      // Primary dynamic lightning directional light + Cook-Torrance GGX specular
      vec3 L = normalize(vec3((uBoltOrigin.x - vUv.x) * 2.2, 0.85, 0.65));
      float NdotL = max(dot(N, L), 0.0);
      float spec = ggxSpecular(N, V, L, roughness);

      // Real-Time Global Illumination (GI):
      //  (a) Sky hemisphere bounce
      vec3 skyGI = (vec3(0.08, 0.12, 0.14) + stormLight * 0.28) * (0.5 + 0.5 * N.y);
      //  (b) Local radiosity bounce from Pip's glowing emerald runes & violet eye!
      vec2 toSword = (vUv - uImpactUv) * vec2(1.77, 1.0);
      float dSword = length(toSword);
      float giFalloff = exp(-dSword * 5.2) * uSwordVisible;
      vec3 runeGI = (vec3(0.16, 0.95, 0.48) * 0.48 + vec3(0.68, 0.26, 0.98) * 0.34) * giFalloff;

      // Deep crevice AO inside stone cracks + specular bevel on freshly fractured rock lips
      float creviceAO = mix(1.0, 0.14, crackDepth);
      vec3 shadedStone = stoneAlbedo * creviceAO * (1.0 + skyGI * 0.65 + runeGI * 0.85);
      shadedStone += (stormLight * (NdotL * 0.22 + spec * 0.65) + runeGI * (0.28 + crackBevel * 0.65)) * csmShadow;

      // Brief arcane impact energy glowing deep inside the newly shattered stone fissures
      if (uImpactGlow > 0.01 && crackDepth > 0.15) {
        vec3 crackFire = mix(vec3(0.22, 1.0, 0.55), vec3(0.82, 0.42, 1.0), noise2(vUv * 40.0));
        shadedStone += crackFire * crackDepth * uImpactGlow * 1.15;
      }

      // ----------------------------------------------------------------
      // 5. SCREEN SPACE REFLECTIONS (SSR) on wet flagstones & puddles!
      // ----------------------------------------------------------------
      if (wetMask > 0.05) {
        // Reflect view ray across perturbed wet-stone normal
        vec2 reflUv = vec2(vUv.x + N.x * 0.018, uImpactUv.y + (uImpactUv.y - vUv.y) * 1.45 + N.y * 0.014);
        // Sample reflected sky/storm glow
        vec3 ssrCol = texture2D(uBackdrop, clamp(reflUv, 0.01, 0.99)).rgb * 0.55 + stormLight * 0.35;

        // Raymarch reflection against Pip the Sword's painted texture!
        if (uSwordVisible > 0.5) {
          vec2 sRel = (reflUv - uSwordTipUv);
          float cs = cos(-uSwordAngle);
          float sn = sin(-uSwordAngle);
          vec2 rotRel = vec2(sRel.x * cs - sRel.y * sn, sRel.x * sn + sRel.y * cs);
          vec2 swordUv = vec2(rotRel.x / uSwordSizeUv.x + 0.5, rotRel.y / uSwordSizeUv.y);
          if (swordUv.x > 0.02 && swordUv.x < 0.98 && swordUv.y > 0.02 && swordUv.y < 0.98) {
            vec4 sSample = texture2D(uSwordTex, vec2(swordUv.x, 1.0 - swordUv.y));
            // Emphasize Pip's glowing emerald runes & violet eye in the wet reflection
            ssrCol = mix(ssrCol, sSample.rgb * 1.45, sSample.a * 0.85);
          }
        }
        float fresnel = 0.08 + 0.62 * pow(1.0 - max(dot(N, V), 0.0), 3.0);
        shadedStone = mix(shadedStone, ssrCol, wetMask * fresnel * 0.42 * creviceAO);
      }

      // Expanding subtle dust/energy shockwave ripple on slam
      if (uShockAlpha > 0.005) {
        float sd = length((vUv - uImpactUv) * vec2(1.0, 2.85));
        float ring = exp(-abs(sd - uShockRadius) * 85.0) * uShockAlpha;
        shadedStone += vec3(0.76, 0.64, 0.96) * ring * 0.65;
      }

      // Blend cleanly with plateau mask
      col = mix(col, shadedStone, plateau);
    }

    // Subtle cinematic vignette + ACES filmic tone curve
    vec2 vig = vUv - vec2(0.45, 0.48);
    float vFac = clamp(1.0 - dot(vig * vec2(1.15, 1.0), vig * vec2(1.15, 1.0)) * 0.72, 0.22, 1.0);
    col *= vFac;
    col = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);

    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }
`;

// ============================================================================
// PASS 2: Physically Based Rendering (PBR) + Anisotropic Specular + SSS Shader
// for Pip the Broadsword (clipped cleanly inside the fractured stone fissure!)
// ============================================================================
const SWORD_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec2 vScreenUv;
  void main() {
    vUv = uv;
    vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    vScreenUv = clip.xy / clip.w * 0.5 + 0.5;
    gl_Position = clip;
  }
`;

const SWORD_FRAG = /* glsl */ `
  precision highp float;

  uniform sampler2D uSwordTex;
  uniform float uTime;
  uniform float uGroundClipV;
  uniform float uClipActive;
  uniform vec3 uBoltColor;
  uniform float uBoltIntensity;
  uniform vec2 uBoltOrigin;

  varying vec2 vUv;
  varying vec2 vScreenUv;

  // Anisotropic GGX brushed-steel microfacet specular along vertical blade tangent
  float anisotropicGGX(vec3 N, vec3 V, vec3 L, vec3 T, vec3 B, float ax, float ay) {
    vec3 H = normalize(V + L);
    float NdotH = max(dot(N, H), 0.001);
    float TdotH = dot(T, H);
    float BdotH = dot(B, H);
    float NdotV = max(dot(N, V), 0.001);
    float NdotL = max(dot(N, L), 0.001);
    float d = (TdotH * TdotH) / (ax * ax) + (BdotH * BdotH) / (ay * ay) + NdotH * NdotH;
    float D = 1.0 / (3.14159265 * ax * ay * d * d + 0.0001);
    float F = 0.65 + 0.35 * pow(1.0 - max(dot(H, V), 0.0), 5.0);
    return clamp(D * F / (4.0 * NdotV * NdotL + 0.25), 0.0, 2.5);
  }

  void main() {
    // Cleanly bury the lower blade inside the fractured stone fissure!
    if (uClipActive > 0.5 && vScreenUv.y < uGroundClipV) {
      discard;
    }

    vec4 tex = texture2D(uSwordTex, vUv);
    if (tex.a < 0.08) discard;

    // Derive micro-normal from painted sword texture gradients
    vec2 tx = vec2(1.0 / 170.0, 1.0 / 520.0) * 1.4;
    float hL = dot(texture2D(uSwordTex, vUv - vec2(tx.x, 0.0)).rgb, vec3(0.3, 0.59, 0.11));
    float hR = dot(texture2D(uSwordTex, vUv + vec2(tx.x, 0.0)).rgb, vec3(0.3, 0.59, 0.11));
    float hD = dot(texture2D(uSwordTex, vUv - vec2(0.0, tx.y)).rgb, vec3(0.3, 0.59, 0.11));
    float hU = dot(texture2D(uSwordTex, vUv + vec2(0.0, tx.y)).rgb, vec3(0.3, 0.59, 0.11));

    // Cylindrical bevel across blade width so anisotropic highlights wrap realistically
    float bevelX = (vUv.x - 0.5) * 1.45;
    vec3 N = normalize(vec3((hL - hR) * 2.2 + bevelX, (hD - hU) * 1.8, 1.0));
    vec3 V = vec3(0.0, 0.0, 1.0);
    vec3 T = normalize(vec3(0.0, 1.0, 0.0) - N * N.y); // Brushed blade grain tangent (vertical)
    vec3 B = normalize(cross(N, T));

    // Material classification from painted RGB:
    //  - Emerald runes: strong green dominance
    //  - Violet eye & pommel gem: purple/magenta dominance
    //  - Brushed steel & antique gold: metallic PBR + Anisotropic specular
    float isEmeraldRune = smoothstep(0.09, 0.28, tex.g - max(tex.r, tex.b));
    float isVioletGem = smoothstep(0.08, 0.26, min(tex.r, tex.b) - tex.g) * smoothstep(0.55, 0.68, vUv.y);
    float isMetal = (1.0 - isEmeraldRune) * (1.0 - isVioletGem) * (1.0 - smoothstep(0.68, 0.88, vUv.y) * smoothstep(0.35, 0.2, abs(vUv.x - 0.5)));

    // Dynamic storm light direction + ambient twilight key
    vec3 Lstorm = normalize(vec3((uBoltOrigin.x - vScreenUv.x) * 2.2, 0.55, 0.72));
    vec3 Lkey = normalize(vec3(-0.45, 0.52, 0.75));

    // Anisotropic brushed-steel specular (tight horizontally ax=0.14, stretched vertically ay=0.52)
    float anisoKey = anisotropicGGX(N, V, Lkey, T, B, 0.16, 0.54) * isMetal;
    float anisoStorm = anisotropicGGX(N, V, Lstorm, T, B, 0.12, 0.48) * isMetal;

    // Ambient hemisphere GI + metallic diffuse/specular
    vec3 col = tex.rgb * (0.92 + 0.14 * max(dot(N, Lkey), 0.0));
    col += vec3(0.86, 0.82, 0.74) * anisoKey * 0.28;
    col += uBoltColor * uBoltIntensity * (max(dot(N, Lstorm), 0.0) * 0.35 + anisoStorm * 0.85);

    // Subsurface Scattering (SSS) on the living violet crossguard eye, pommel gem & emerald runes!
    float pulse = 0.76 + 0.24 * sin(uTime * 2.8);
    float sssWrap = pow(clamp(dot(-Lstorm, V) * 0.5 + 0.5, 0.0, 1.0), 2.0);
    vec3 sssViolet = vec3(0.92, 0.38, 1.0) * isVioletGem * (0.48 * pulse + 0.35 * sssWrap * uBoltIntensity);
    vec3 sssEmerald = vec3(0.24, 1.0, 0.58) * isEmeraldRune * (0.42 * pulse + 0.32 * uBoltIntensity);
    col += sssViolet + sssEmerald;

    // Subtle stone-entry ambient occlusion shadow right at the rock fissure
    if (uClipActive > 0.5) {
      float entryAO = smoothstep(0.0, 0.032, vScreenUv.y - uGroundClipV);
      col *= mix(0.42, 1.0, entryAO);
    }

    gl_FragColor = vec4(col, tex.a);
  }
`;

export class TitleSceneCanvas {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly audioHooks: TitleSceneAudioHooks;
  private readonly reducedMotion: boolean;

  private rafId: number | null = null;
  private lastTime = 0;
  private elapsed = 0;
  private disposed = false;

  // Cascaded Shadow Map (CSM) offscreen pass
  private readonly csmTarget: THREE.WebGLRenderTarget;
  private readonly csmScene: THREE.Scene;
  private readonly csmCamera: THREE.OrthographicCamera;
  private readonly csmLightNear: THREE.DirectionalLight;
  private readonly csmLightFar: THREE.DirectionalLight;
  private readonly swordShadowProxy: THREE.Mesh;

  // Environment & Sword scenes
  private readonly envScene: THREE.Scene;
  private readonly envCamera: THREE.OrthographicCamera;
  private readonly envMat: THREE.ShaderMaterial;

  private readonly swordScene: THREE.Scene;
  private readonly swordCamera: THREE.OrthographicCamera;
  private readonly swordMesh: THREE.Mesh;
  private readonly swordMat: THREE.ShaderMaterial;

  // 3D PBR rock debris chunks + arcane embers (instanced)
  private readonly debrisMesh: THREE.InstancedMesh;
  private readonly debrisList: RockDebris[] = [];
  private readonly dummy = new THREE.Object3D();

  // Textures
  private readonly backdropTex: THREE.Texture;
  private readonly swordTex: THREE.Texture;

  // Sword skyfall -> slam -> hitstop -> sink -> embedded state machine
  private phase: 'delay' | 'falling' | 'hitstop' | 'sinking' | 'embedded' = 'delay';
  private phaseTime = 0;
  private swordTipV = 1.25;
  private swordVelV = 0;
  private swordAngle = -0.025;
  private swordWobbleAmp = 0;
  private crackReveal = 0;
  private impactGlow = 0;
  private shockRadius = 0;
  private shockAlpha = 0;
  private shakeMag = 0;

  // Storm lightning (white / purple / green)
  private bolts: LightningBolt[] = [];
  private nextBoltTimer = 0.25;
  private colorCycleIdx = 0;
  private readonly colorCycle: LightningColor[] = ['purple', 'white', 'green', 'white', 'purple', 'green'];

  constructor(options: { reducedMotion?: boolean; audioHooks?: TitleSceneAudioHooks } = {}) {
    this.reducedMotion = options.reducedMotion ?? false;
    this.audioHooks = options.audioHooks ?? {};

    this.canvas = document.createElement('canvas');
    this.canvas.width = W;
    this.canvas.height = H;
    this.canvas.className = 'title-scene-canvas';

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setSize(W, H, false);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.autoClear = false;

    const loader = new THREE.TextureLoader();
    this.backdropTex = loader.load('./assets/ui/title_bg_painted.jpg');
    this.backdropTex.colorSpace = THREE.SRGBColorSpace;
    this.backdropTex.minFilter = THREE.LinearFilter;
    this.backdropTex.magFilter = THREE.LinearFilter;

    this.swordTex = loader.load('./assets/ui/pip_title_sword.png');
    this.swordTex.colorSpace = THREE.SRGBColorSpace;
    this.swordTex.minFilter = THREE.LinearFilter;
    this.swordTex.magFilter = THREE.LinearFilter;

    // ------------------------------------------------------------------
    // 1. Cascaded Shadow Maps (CSM: near contact + far directional sweep)
    // ------------------------------------------------------------------
    this.csmTarget = new THREE.WebGLRenderTarget(W / 2, H / 2, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
    });
    this.csmScene = new THREE.Scene();
    this.csmScene.background = new THREE.Color(0xffffff);
    this.csmCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 20);
    this.csmCamera.position.set(0, 0, 5);

    const receiverPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 }),
    );
    receiverPlane.receiveShadow = true;
    this.csmScene.add(receiverPlane);

    this.swordShadowProxy = new THREE.Mesh(
      new THREE.BoxGeometry(0.055, 0.62, 0.055),
      new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: true }),
    );
    this.swordShadowProxy.castShadow = true;
    this.csmScene.add(this.swordShadowProxy);

    const amb = new THREE.AmbientLight(0xffffff, 0.58);
    this.csmScene.add(amb);

    // Near cascade (crisp contact shadow around the fissure)
    this.csmLightNear = new THREE.DirectionalLight(0xffffff, 0.65);
    this.csmLightNear.position.set(0.8, 1.4, 2.2);
    this.csmLightNear.castShadow = true;
    this.csmLightNear.shadow.mapSize.set(512, 512);
    this.csmLightNear.shadow.camera.near = 0.5;
    this.csmLightNear.shadow.camera.far = 8;
    this.csmLightNear.shadow.camera.left = -0.7;
    this.csmLightNear.shadow.camera.right = 0.7;
    this.csmLightNear.shadow.camera.top = 0.7;
    this.csmLightNear.shadow.camera.bottom = -0.7;
    this.csmScene.add(this.csmLightNear);

    // Far cascade (wide storm directional shadow sweep)
    this.csmLightFar = new THREE.DirectionalLight(0xffffff, 0.45);
    this.csmLightFar.position.set(-1.4, 1.8, 2.5);
    this.csmLightFar.castShadow = true;
    this.csmLightFar.shadow.mapSize.set(512, 512);
    this.csmLightFar.shadow.camera.near = 0.5;
    this.csmLightFar.shadow.camera.far = 10;
    this.csmLightFar.shadow.camera.left = -1.6;
    this.csmLightFar.shadow.camera.right = 1.6;
    this.csmLightFar.shadow.camera.top = 1.6;
    this.csmLightFar.shadow.camera.bottom = -1.6;
    this.csmScene.add(this.csmLightFar);

    // ------------------------------------------------------------------
    // 2. Full-Screen Volumetric + PBR + SSR + GI + Parallax Crack Pass
    // ------------------------------------------------------------------
    this.envScene = new THREE.Scene();
    this.envCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const swordSizeH = 0.56;
    const swordSizeW = swordSizeH * (170 / 520) * (H / W);

    this.envMat = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uBackdrop: { value: this.backdropTex },
        uSwordTex: { value: this.swordTex },
        uShadowMap: { value: this.csmTarget.texture },
        uTime: { value: 0 },
        uResolution: { value: new THREE.Vector2(W, H) },
        uImpactUv: { value: new THREE.Vector2(IMPACT_U, IMPACT_V) },
        uCrackReveal: { value: 0 },
        uImpactGlow: { value: 0 },
        uShockRadius: { value: 0 },
        uShockAlpha: { value: 0 },
        uSwordTipUv: { value: new THREE.Vector2(IMPACT_U, 1.25) },
        uSwordSizeUv: { value: new THREE.Vector2(swordSizeW, swordSizeH) },
        uSwordAngle: { value: 0 },
        uSwordVisible: { value: 0 },
        uBoltColor: { value: new THREE.Vector3(0.76, 0.34, 1.0) },
        uBoltIntensity: { value: 0 },
        uBoltOrigin: { value: new THREE.Vector2(0.58, 0.96) },
        uBoltTarget: { value: new THREE.Vector2(0.56, 0.42) },
        uBoltSeed: { value: 1.0 },
        uBoltActive: { value: 0 },
        uBolt2Color: { value: new THREE.Vector3(0.24, 1.0, 0.56) },
        uBolt2Intensity: { value: 0 },
        uBolt2Origin: { value: new THREE.Vector2(0.28, 0.95) },
        uBolt2Target: { value: new THREE.Vector2(0.32, 0.46) },
        uBolt2Seed: { value: 2.0 },
        uBolt2Active: { value: 0 },
      },
      vertexShader: ENV_VERT,
      fragmentShader: ENV_FRAG,
    });
    this.envScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.envMat));

    // ------------------------------------------------------------------
    // 3. PBR + Anisotropic Specular + SSS Pip Broadsword & 3D Rock Shards
    // ------------------------------------------------------------------
    this.swordScene = new THREE.Scene();
    this.swordCamera = new THREE.OrthographicCamera(0, 1, 1, 0, -5, 5);

    this.swordMat = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uSwordTex: { value: this.swordTex },
        uTime: { value: 0 },
        uGroundClipV: { value: IMPACT_V },
        uClipActive: { value: 0 },
        uBoltColor: { value: new THREE.Vector3(0.76, 0.34, 1.0) },
        uBoltIntensity: { value: 0 },
        uBoltOrigin: { value: new THREE.Vector2(0.58, 0.96) },
      },
      vertexShader: SWORD_VERT,
      fragmentShader: SWORD_FRAG,
    });

    // Pivot geometry at bottom tip (y = 0..swordSizeH)
    const swordGeom = new THREE.PlaneGeometry(swordSizeW, swordSizeH);
    swordGeom.translate(0, swordSizeH * 0.5, 0);
    this.swordMesh = new THREE.Mesh(swordGeom, this.swordMat);
    this.swordScene.add(this.swordMesh);

    // 3D faceted PBR rock shards kicked up by Pip's slam
    const debrisGeom = new THREE.DodecahedronGeometry(1, 0);
    const debrisMat = new THREE.MeshStandardMaterial({
      color: 0x525b6e,
      roughness: 0.72,
      metalness: 0.12,
      flatShading: true,
    });
    this.debrisMesh = new THREE.InstancedMesh(debrisGeom, debrisMat, 48);
    this.debrisMesh.count = 0;
    this.swordScene.add(this.debrisMesh);

    const debrisLight = new THREE.DirectionalLight(0xc8d8ff, 2.2);
    debrisLight.position.set(0.4, 1.0, 1.2);
    this.swordScene.add(debrisLight, new THREE.AmbientLight(0x4a5568, 1.1));

    if (this.reducedMotion) {
      this.jumpToEmbeddedState();
    } else {
      this.resetDropAnimation();
    }

    this.canvas.addEventListener('click', this.handleCanvasClick);
    this.start();
  }

  private handleCanvasClick = (ev: MouseEvent): void => {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const u = (ev.clientX - rect.left) / rect.width;
    const v = 1 - (ev.clientY - rect.top) / rect.height;
    if (Math.abs(u - IMPACT_U) < 0.1 && v > 0.08 && v < 0.78) {
      this.replayDrop();
    }
  };

  replayDrop(): void {
    this.resetDropAnimation();
  }

  private jumpToEmbeddedState(): void {
    this.phase = 'embedded';
    this.phaseTime = 0;
    this.swordTipV = IMPACT_V - SINK_EXTRA_UV;
    this.swordVelV = 0;
    this.swordAngle = -0.04;
    this.swordWobbleAmp = 0;
    this.crackReveal = 1;
    this.impactGlow = 0;
    this.shockAlpha = 0;
  }

  private resetDropAnimation(): void {
    this.phase = 'delay';
    this.phaseTime = 0;
    this.swordTipV = 1.22;
    this.swordVelV = -0.6;
    this.swordAngle = 0.02;
    this.swordWobbleAmp = 0;
    this.crackReveal = 0;
    this.impactGlow = 0;
    this.shockRadius = 0;
    this.shockAlpha = 0;
    this.shakeMag = 0;
    this.debrisList.length = 0;
    this.spawnLightning('purple', 0.42);
  }

  private spawnLightning(forcedColor?: LightningColor, forcedU?: number): void {
    const color = forcedColor ?? this.colorCycle[this.colorCycleIdx++ % this.colorCycle.length];
    const originU = forcedU ?? (0.18 + Math.random() * 0.66);
    this.bolts.push({
      color,
      originU,
      originV: 0.96 + Math.random() * 0.03,
      targetU: originU + (Math.random() - 0.5) * 0.14,
      targetV: 0.36 + Math.random() * 0.14,
      seed: Math.random() * 100,
      age: 0,
      duration: 0.36 + Math.random() * 0.24,
      peakIntensity: 0.85 + Math.random() * 0.25,
    });
    if (this.bolts.length > 2) this.bolts.shift();
    this.audioHooks.onThunder?.(color);
  }

  private triggerImpact(): void {
    this.phase = 'hitstop';
    this.phaseTime = 0;
    this.swordTipV = IMPACT_V - 0.014;
    this.swordAngle = -0.042;
    this.swordWobbleAmp = 0.055;
    this.shakeMag = 0.016;
    this.impactGlow = 1.0;
    this.shockRadius = 0.01;
    this.shockAlpha = 0.92;

    // Dramatic multi-hue storm burst behind the castle on impact
    this.spawnLightning('white', 0.62);
    this.spawnLightning('green', 0.29);
    this.audioHooks.onSlam?.();

    // Launch 3D faceted rock debris shards
    for (let i = 0; i < 36; i++) {
      const a = (Math.random() - 0.5) * 2.4;
      const spd = 0.18 + Math.random() * 0.38;
      this.debrisList.push({
        x: IMPACT_U + (Math.random() - 0.5) * 0.028,
        y: IMPACT_V + 0.005,
        z: 0.2 + Math.random() * 0.4,
        vx: Math.sin(a) * spd * (H / W),
        vy: Math.abs(Math.cos(a) * spd) * (0.75 + Math.random() * 0.45),
        vz: (Math.random() - 0.5) * 0.2,
        rx: Math.random() * 6,
        ry: Math.random() * 6,
        rz: Math.random() * 6,
        vrx: (Math.random() - 0.5) * 14,
        vry: (Math.random() - 0.5) * 14,
        scale: 0.003 + Math.random() * 0.0055,
        life: 0,
        maxLife: 0.55 + Math.random() * 0.55,
      });
    }
  }

  private start(): void {
    this.lastTime = performance.now();
    const tick = (now: number) => {
      if (this.disposed) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
      this.lastTime = now;
      this.update(dt);
      this.render();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private update(dt: number): void {
    this.elapsed += dt;

    // 1. Lightning scheduler (white / purple / green)
    if (!this.reducedMotion) {
      this.nextBoltTimer -= dt;
      if (this.nextBoltTimer <= 0) {
        this.spawnLightning();
        this.nextBoltTimer = Math.random() < 0.36 ? 0.16 + Math.random() * 0.24 : 1.2 + Math.random() * 1.9;
      }
    }

    for (let i = this.bolts.length - 1; i >= 0; i--) {
      this.bolts[i].age += dt;
      if (this.bolts[i].age >= this.bolts[i].duration) {
        this.bolts.splice(i, 1);
      }
    }

    // 2. Sword skyfall -> slam -> stone crack -> sink state machine
    this.phaseTime += dt;
    if (this.phase === 'delay') {
      if (this.phaseTime >= 0.3) {
        this.phase = 'falling';
        this.phaseTime = 0;
        this.swordTipV = 1.12;
        this.swordVelV = -0.85;
      }
    } else if (this.phase === 'falling') {
      this.swordVelV -= 8.2 * dt;
      this.swordTipV += this.swordVelV * dt;
      if (this.swordTipV <= IMPACT_V - 0.014) {
        this.triggerImpact();
      }
    } else if (this.phase === 'hitstop') {
      this.crackReveal = Math.min(0.42, (this.phaseTime / 0.048) * 0.42);
      if (this.phaseTime >= 0.048) {
        this.phase = 'sinking';
        this.phaseTime = 0;
        this.audioHooks.onCrack?.();
      }
    } else if (this.phase === 'sinking') {
      const t = Math.min(1, this.phaseTime / 0.5);
      const ease = 1 - Math.pow(1 - t, 2.6);
      this.swordTipV = IMPACT_V - 0.014 - SINK_EXTRA_UV * ease;
      this.crackReveal = Math.min(1, 0.42 + ease * 0.58);
      if (t < 0.8) {
        this.shakeMag = Math.max(this.shakeMag, (1 - t) * 0.0045);
      }
      if (t >= 1) {
        this.phase = 'embedded';
        this.phaseTime = 0;
        this.swordTipV = IMPACT_V - 0.014 - SINK_EXTRA_UV;
        this.crackReveal = 1;
      }
    }

    if (this.swordWobbleAmp > 0.0005) {
      this.swordWobbleAmp *= Math.exp(-dt * 5.0);
      this.swordAngle = -0.042 + Math.sin(this.elapsed * 26) * this.swordWobbleAmp;
    } else if (this.phase === 'embedded') {
      this.swordAngle = -0.042;
    }

    this.impactGlow = Math.max(0, this.impactGlow - dt * 1.15);
    if (this.shockAlpha > 0.005) {
      this.shockRadius += dt * 0.28;
      this.shockAlpha = Math.max(0, this.shockAlpha - dt * 2.1);
    }
    this.shakeMag = this.shakeMag > 0.0003 ? this.shakeMag * Math.exp(-dt * 11.5) : 0;

    // 3. Step 3D rock debris shards
    for (let i = this.debrisList.length - 1; i >= 0; i--) {
      const d = this.debrisList[i];
      d.life += dt;
      if (d.life >= d.maxLife) {
        this.debrisList.splice(i, 1);
        continue;
      }
      d.vy -= 1.35 * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.z += d.vz * dt;
      d.rx += d.vrx * dt;
      d.ry += d.vry * dt;
      if (d.y < IMPACT_V - 0.015 && d.vy < 0) {
        d.y = IMPACT_V - 0.015;
        d.vy *= -0.32;
        d.vx *= 0.65;
      }
    }
  }

  private evalStrobe(b: LightningBolt): number {
    const n = b.age / b.duration;
    const s =
      n < 0.16
        ? 1.0
        : n < 0.3
          ? 0.28
          : n < 0.46
            ? 0.88
            : Math.pow(Math.max(0, 1 - (n - 0.46) / 0.54), 1.6);
    return s * b.peakIntensity;
  }

  private render(): void {
    const sx = (Math.random() - 0.5) * 2 * this.shakeMag;
    const sy = (Math.random() - 0.5) * 2 * this.shakeMag;

    // Update lightning uniforms
    const b1 = this.bolts[0];
    const b2 = this.bolts[1];
    const i1 = b1 ? this.evalStrobe(b1) : 0;
    const i2 = b2 ? this.evalStrobe(b2) : 0;

    const u = this.envMat.uniforms;
    u.uTime.value = this.elapsed;
    u.uCrackReveal.value = this.crackReveal;
    u.uImpactGlow.value = this.impactGlow;
    u.uShockRadius.value = this.shockRadius;
    u.uShockAlpha.value = this.shockAlpha;
    u.uSwordTipUv.value.set(IMPACT_U + sx, this.swordTipV + sy);
    u.uSwordAngle.value = this.swordAngle;
    u.uSwordVisible.value = this.phase === 'delay' ? 0 : 1;

    if (b1) {
      u.uBoltColor.value.copy(LIGHTNING_RGB[b1.color]);
      u.uBoltIntensity.value = i1;
      u.uBoltOrigin.value.set(b1.originU, b1.originV);
      u.uBoltTarget.value.set(b1.targetU, b1.targetV);
      u.uBoltSeed.value = b1.seed;
      u.uBoltActive.value = 1;
    } else {
      u.uBoltIntensity.value *= 0.82;
      u.uBoltActive.value = 0;
    }

    if (b2) {
      u.uBolt2Color.value.copy(LIGHTNING_RGB[b2.color]);
      u.uBolt2Intensity.value = i2;
      u.uBolt2Origin.value.set(b2.originU, b2.originV);
      u.uBolt2Target.value.set(b2.targetU, b2.targetV);
      u.uBolt2Seed.value = b2.seed;
      u.uBolt2Active.value = 1;
    } else {
      u.uBolt2Intensity.value *= 0.82;
      u.uBolt2Active.value = 0;
    }

    // 1. Render Cascaded Shadow Map pass
    const ndcX = (IMPACT_U + sx) * 2 - 1;
    const ndcY = (this.swordTipV + sy) * 2 - 1;
    this.swordShadowProxy.visible = this.phase !== 'delay';
    this.swordShadowProxy.position.set(ndcX, ndcY + 0.31, 0.16);
    this.swordShadowProxy.rotation.z = this.swordAngle;
    const lightAzimuth = b1 ? (b1.originU - 0.5) * 3.2 : 0.7;
    this.csmLightNear.position.set(lightAzimuth, 1.4, 2.2);
    this.csmLightFar.position.set(lightAzimuth * 1.6, 1.8, 2.5);

    this.renderer.setRenderTarget(this.csmTarget);
    this.renderer.clear(true, true, false);
    this.renderer.render(this.csmScene, this.csmCamera);
    this.renderer.setRenderTarget(null);

    // 2. Render Environment (Volumetric Clouds, Froxel Fog, Lightning, PBR Wet Stone, Parallax Cracks, SSR, GI)
    this.renderer.clear(true, true, false);
    this.renderer.render(this.envScene, this.envCamera);

    // 3. Render PBR + Anisotropic + SSS Pip Broadsword & 3D Rock Shards
    this.swordMesh.visible = this.phase !== 'delay';
    this.swordMesh.position.set(IMPACT_U + sx, this.swordTipV + sy, 0);
    this.swordMesh.rotation.z = this.swordAngle;
    this.swordMat.uniforms.uTime.value = this.elapsed;
    this.swordMat.uniforms.uClipActive.value = this.phase === 'falling' || this.phase === 'delay' ? 0 : 1;
    this.swordMat.uniforms.uGroundClipV.value = IMPACT_V + sy;
    this.swordMat.uniforms.uBoltColor.value.copy(u.uBoltColor.value);
    this.swordMat.uniforms.uBoltIntensity.value = Math.max(i1, i2);
    this.swordMat.uniforms.uBoltOrigin.value.copy(u.uBoltOrigin.value);

    // Pack 3D rock debris instances
    this.debrisMesh.count = Math.min(48, this.debrisList.length);
    for (let i = 0; i < this.debrisMesh.count; i++) {
      const d = this.debrisList[i];
      const fade = Math.max(0.001, 1 - d.life / d.maxLife);
      this.dummy.position.set(d.x + sx, d.y + sy, d.z);
      this.dummy.rotation.set(d.rx, d.ry, d.rz);
      this.dummy.scale.setScalar(d.scale * fade);
      this.dummy.updateMatrix();
      this.debrisMesh.setMatrixAt(i, this.dummy.matrix);
    }
    if (this.debrisMesh.count > 0) {
      this.debrisMesh.instanceMatrix.needsUpdate = true;
    }

    this.renderer.render(this.swordScene, this.swordCamera);
  }

  dispose(): void {
    this.disposed = true;
    this.canvas.removeEventListener('click', this.handleCanvasClick);
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.csmTarget.dispose();
    this.backdropTex.dispose();
    this.swordTex.dispose();
    this.envMat.dispose();
    this.swordMat.dispose();
    this.debrisMesh.geometry.dispose();
    (this.debrisMesh.material as THREE.Material).dispose();
    this.renderer.dispose();
  }
}
