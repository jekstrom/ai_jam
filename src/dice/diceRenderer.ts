import * as THREE from 'three/webgpu';
import {
  Fn,
  abs,
  attribute,
  cameraPosition,
  ceil,
  dFdx,
  dFdy,
  fwidth,
  max,
  min,
  output,
  cos,
  cross,
  dot,
  float,
  instanceIndex,
  length,
  equal,
  floor,
  mix,
  normalLocal,
  normalize,
  positionLocal,
  pow,
  select,
  sin,
  smoothstep,
  storage,
  texture,
  textureLevel,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import {
  FLOATS_PER_DIE,
  SPHERE_FACE_BUCKET,
  type DiceHandoffFrame,
} from './handoff.ts';
import {
  ATLAS_COLS,
  ATLAS_ROWS,
  BLANK_CELL,
  FACE_UV_STRIDE,
  GLYPH_ROW,
  MAX_LABEL_GLYPHS,
  colorForFaceBucket,
  createDiceAtlasTexture,
  createGeometryForBucket,
  encodeBigNumGlyphs,
  getFaceFrameTexture,
  topFaceValue,
} from './diceAtlas.ts';
import { BucketManager, sampleReshapeMorph } from './bucketManager.ts';
import { requestHeroDieModel, type HeroDieModel } from './heroDieModels.ts';
import { DuneDetail, DUNE_DETAIL_ASPECT } from './duneDetail.ts';

export type RendererBackendKind = 'webgpu' | 'webgl2';

export interface DiceRendererOptions {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  preferredBackend?: 'auto' | 'webgpu' | 'webgl2';
  fluidParticleCount?: number;
  fluidEnabled?: boolean;
}

export interface DiceRenderStats {
  backend: RendererBackendKind;
  gpuInfo: string;
  drawCalls: number;
  triangles: number;
  tier1Count: number;
  tier2Count: number;
  bakedCount: number;
  fluidParticles: number;
  fluidEnabled: boolean;
  meltingCount: number;
  uploadMs: number;
  uploadBytes: number;
  submitMs: number;
  totalCpuMs: number;
  gpuMs: number | null;
  duneTargetWidth: number;
  duneTargetHeight: number;
  livePolyBuckets: number;
  sphereDice: number;
  morphingDice: number;
  duneStampMs?: number;
  duneDetailRebuildMs?: number;
  duneDetailRebuilds?: number;
}

interface InstancedBucket {
  faceBucket: number;
  colorR: number;
  colorG: number;
  colorB: number;
  mesh: THREE.Mesh;
  geom: THREE.InstancedBufferGeometry;
  prevPosScale: Float32Array;
  currPosScale: Float32Array;
  prevQuat: Float32Array;
  currQuat: Float32Array;
  colorPulse: Float32Array;
  morph: Float32Array;
  labelInfo: Float32Array;
  glyphs: Float32Array;
  prevPosAttr: THREE.InstancedBufferAttribute;
  currPosAttr: THREE.InstancedBufferAttribute;
  prevQuatAttr: THREE.InstancedBufferAttribute;
  currQuatAttr: THREE.InstancedBufferAttribute;
  colorPulseAttr: THREE.InstancedBufferAttribute;
  morphAttr: THREE.InstancedBufferAttribute;
  labelInfoAttr: THREE.InstancedBufferAttribute;
  glyphAttrs: THREE.InstancedBufferAttribute[];
  capacity: number;
  count: number;
  partialUploads: boolean;
  sphereLabels: boolean;
  heroRequested?: boolean;
  heroModel?: boolean;
}

const ARENA_WORLD_W = 42;
const ARENA_WORLD_D = 32;
const MAX_MELT = 400;
const MAX_UPLOAD_RANGES = 8;
const MAX_DUNE_W = 3072;

function makeFloatUniform(v: number) {
  return uniform(v);
}
type FloatUniform = ReturnType<typeof makeFloatUniform>;
function makeVec2Uniform(x: number, y: number) { return uniform(new THREE.Vector2(x, y)); }
type Vec2Uniform = ReturnType<typeof makeVec2Uniform>;

/**
 * Custom TSL material that performs 60 Hz -> high-Hz transform interpolation
 * (position lerp + shortest-path quaternion nlerp) and vertex rotation entirely
 * on the GPU with zero CPU sin/cos or Matrix4 composition.
 */
function makeVec3Uniform(x: number, y: number, z: number) { return uniform(new THREE.Vector3(x, y, z)); }
type Vec3Uniform = ReturnType<typeof makeVec3Uniform>;
function makeVec4Uniform() { return uniform(new THREE.Vector4(0, 0, 1, 0)); }
type Vec4Uniform = ReturnType<typeof makeVec4Uniform>;
type FNode = THREE.Node<'float'>;
type VNode = THREE.Node<'vec3'>;

interface LabelView {
  right: Vec3Uniform;
  up: Vec3Uniform;
  pixels: FloatUniform;
  detail: Vec4Uniform;
  stampCap: FloatUniform;
}

function atlasMask(atlas: THREE.Texture, cell: FNode, x: FNode, y: FNode) {
  const col = cell.mod(float(ATLAS_COLS));
  const row = floor(cell.div(float(ATLAS_COLS)));
  const lx = x.mul(0.5).add(0.5).clamp(0.015, 0.985);
  const ly = float(0.5).sub(y.mul(0.5)).clamp(0.015, 0.985);
  const coord = vec2(col.add(lx).div(float(ATLAS_COLS)), float(1).sub(row.add(ly).div(float(ATLAS_ROWS))));
  // Use derivatives of the unclamped face coordinates so cell changes do not select a blurry mip.
  const gx = vec2(dFdx(x).mul(0.5 / ATLAS_COLS), dFdx(y).mul(0.5 / ATLAS_ROWS));
  const gy = vec2(dFdy(x).mul(0.5 / ATLAS_COLS), dFdy(y).mul(0.5 / ATLAS_ROWS));
  const sampled = texture(atlas, coord).grad(gx, gy);
  const insideX = float(1).sub(smoothstep(float(0.96), float(1.02), abs(x)));
  const insideY = float(1).sub(smoothstep(float(0.96), float(1.02), abs(y)));
  const inside = insideX.mul(insideY);
  return vec2(
    smoothstep(float(0.25), float(0.65), sampled.r).mul(inside),
    smoothstep(float(0.25), float(0.65), sampled.g).mul(inside),
  );
}

function roundedBand(x: FNode, y: FNode, hw: FNode, hh: FNode, radius: FNode): FNode {
  const qx = abs(x).sub(hw).add(radius);
  const qy = abs(y).sub(hh).add(radius);
  const outside = length(vec2(max(qx, float(0)), max(qy, float(0))));
  return outside.add(min(max(qx, qy), float(0))).sub(radius);
}

/** Rotates the stored face axes in the vertex stage, once per vertex. */
function faceBasis(qxyz: VNode, qw: FNode, suffix: string): readonly [VNode, VNode] {
  const info = attribute('aLabelInfo', 'vec2');
  const bucket = floor(floor(info.y.add(0.5)).div(4));
  const cell = floor(uv().x.div(float(FACE_UV_STRIDE))).clamp(0, 99);
  const tex = getFaceFrameTexture();
  const axis = (offset: number, name: string): VNode => {
    const coord = vec2(cell.mul(2).add(offset + 0.5).div(200), bucket.clamp(0, 100).add(0.5).div(101));
    const local = textureLevel(tex, coord, float(0)).rgb.mul(2).sub(1) as unknown as VNode;
    const t = cross(qxyz, local).mul(2);
    const rotated = local.add(t.mul(qw)).add(cross(qxyz, t));
    return rotated.toVarying(name + suffix) as unknown as VNode;
  };
  return [axis(0, 'vFaceU'), axis(1, 'vFaceV')];
}

/** Shared label shading for live dice and baked dune stamps. */
function diceLabelColor(
  atlas: THREE.Texture,
  view: LabelView,
  baseColor: VNode,
  dieWorld: VNode,
  center: VNode,
  morphBlend: FNode,
  baked: boolean,
  basisU: VNode,
  basisV: VNode,
) {
  // Interpolated instance values are slightly imprecise; restore the integers before comparing.
  const rawLabel = attribute('aLabelInfo', 'vec2');
  const encodedLabel = floor(rawLabel.y.add(0.5));
  const labelBucket = floor(encodedLabel.div(4));
  const aLabel = {
    x: floor(rawLabel.x.add(0.5)) as FNode,
    y: encodedLabel.sub(labelBucket.mul(4)) as FNode,
  };
  const packed = uv();
  const cell = floor(packed.x.div(float(FACE_UV_STRIDE))).clamp(0, BLANK_CELL);
  const lx = packed.x.sub(cell.mul(float(FACE_UV_STRIDE))).sub(float(FACE_UV_STRIDE / 2));
  const ly = packed.y;

  const cameraRight = (baked ? vec3(1, 0, 0) : view.right) as unknown as VNode;
  const cameraUp = (baked ? vec3(0, 0, -1) : view.up) as unknown as VNode;
  const hg = vec2(dot(basisU, cameraRight), dot(basisV, cameraRight));
  const vg = vec2(dot(basisU, cameraUp), dot(basisV, cameraUp));
  const hn = hg.div(max(length(hg), float(1e-6)));
  const vn = vg.div(max(length(vg), float(1e-6)));
  // Combine both directions into an orthonormal, non-mirrored text basis.
  const upX = hn.y.negate().add(vn.x);
  const upY = hn.x.add(vn.y);
  const upLength = length(vec2(upX, upY));
  const validUp = upLength.greaterThan(float(0.001));
  const safeUp = max(upLength, float(0.001));
  const textUpX = select(validUp, upX.div(safeUp), float(0));
  const textUpY = select(validUp, upY.div(safeUp), float(1));
  const textX = lx.mul(textUpY).sub(ly.mul(textUpX));
  const textY = lx.mul(textUpX).add(ly.mul(textUpY));
  // Offscreen dune stamps display the atlas glyphs upside down unless their vertical coordinate is reversed.
  const faceMask = atlasMask(atlas, cell, textX, baked ? textY.negate() : textY);
  const derivative = max(
    length(vec2(dFdx(lx), dFdx(ly))),
    length(vec2(dFdy(lx), dFdy(ly))),
  );
  const labelPixels = float(2).div(max(derivative, float(0.00001)));
  const isTop = equal(cell.add(1), aLabel.x);
  const smallVisibility = smoothstep(float(10), float(17), labelPixels);
  const numbered = cell.lessThan(float(BLANK_CELL)).select(float(1), float(0));
  const morphVisibility = float(1).sub(smoothstep(float(0.1), float(0.55), morphBlend));
  const faceVisibility = select(isTop, float(1), smallVisibility).mul(numbered).mul(morphVisibility);

  const nrm = normalize(dieWorld);
  const toCamera = baked ? vec3(0, 1, 0) : normalize(cameraPosition.sub(center));
  const dir = normalize(vec3(0, 0.5, 0).add(toCamera));
  const right = normalize(cameraRight.sub(dir.mul(dot(cameraRight, dir))));
  const labelUp = cross(dir, right);
  const px = dot(nrm, right);
  const py = dot(nrm, labelUp);
  const facing = smoothstep(float(0.28), float(0.4), dot(nrm, dir));

  const dimple = sin(nrm.x.mul(28.0)).mul(sin(nrm.y.mul(24.0))).mul(sin(nrm.z.mul(26.0)));
  const facet = smoothstep(float(0.15), float(0.85), dimple.mul(0.5).add(0.5));
  const sphereMode = equal(aLabel.y, float(1)).select(float(1), float(0));
  const highMode = equal(aLabel.y, float(2)).select(float(1), float(0));

  // Approximate diameter of the die on screen, independent of individual face size.
  const distanceToCamera = max(length(cameraPosition.sub(center)), float(0.1));
  const diePixels = length(dieWorld).mul(2).mul(view.pixels).div(distanceToCamera);
  // High-face dice show their top result across the upper cap when single faces are small.
  const topCap = highMode.mul(baked
    ? view.stampCap
    : float(1).sub(smoothstep(float(115), float(145), diePixels)));

  const inkDark = vec3(0.006, 0.005, 0.004);
  const inkLight = vec3(1.0, 0.965, 0.84);

  let faceInk = faceMask.x.mul(faceVisibility);
  let faceOutline = faceMask.y.mul(faceVisibility);

  // Enlarged top result for dice whose faces are too small to read.
  const topCell = aLabel.x.sub(1).clamp(0, 99);
  const topEnvX = select(aLabel.x.lessThan(float(10)), float(0.50), select(aLabel.x.greaterThan(float(99)), float(0.82), float(0.76)));
  const topEnvY = select(aLabel.x.lessThan(float(10)), float(0.78), select(aLabel.x.greaterThan(float(99)), float(0.43), float(0.53)));
  const topScale = min(float(0.56).div(topEnvX), float(0.36).div(topEnvY));
  const topX = px.div(topScale);
  const topY = py.div(topScale);
  const topMask = atlasMask(atlas, topCell, topX, baked ? topY.negate() : topY);
  const topDistance = roundedBand(px, py, topEnvX.mul(topScale).add(0.12), topEnvY.mul(topScale).add(0.12), float(0.20));
  const topBand = float(1).sub(smoothstep(float(-0.012), float(0.012), topDistance)).mul(facing).mul(topCap).mul(morphVisibility);

  faceInk = faceInk.mul(float(1).sub(topBand));
  faceOutline = faceOutline.mul(float(1).sub(topBand));

  const polyBase = baseColor;
  let result = mix(polyBase, inkLight, faceOutline);
  result = mix(result, inkDark, faceInk);
  let coverage = max(faceOutline, faceInk);

  result = mix(result, vec3(0.018, 0.014, 0.012), topBand);
  const topInk = topMask.x.mul(topBand);
  result = mix(result, inkLight, topInk);
  coverage = max(coverage, topBand);

  if (!baked) {
    const glyphs = [
      attribute('aGlyph0', 'vec4'),
      attribute('aGlyph1', 'vec4'),
      attribute('aGlyph2', 'vec4'),
      attribute('aGlyph3', 'vec4'),
      attribute('aGlyph4', 'vec4'),
    ];
    const count = aLabel.x.max(1).min(MAX_LABEL_GLYPHS);
    const twoRows = count.greaterThan(float(7));
    const columns = select(twoRows, ceil(count.mul(0.5)), count);
    const slotWidth = min(float(0.42), float(1.58).div(columns));
    const bandWidth = slotWidth.mul(columns);
    const glyphHeight = min(select(twoRows, float(0.50), float(0.98)), slotWidth.mul(2.5));
    const rowSpacing = glyphHeight.mul(1.08);

    const rowIndex = select(twoRows, select(py.lessThan(float(0)), float(1), float(0)), float(0));
    const rowStart = rowIndex.mul(columns);
    const rowCount = min(columns, count.sub(rowStart)).max(1);
    const rowWidth = rowCount.mul(slotWidth);
    const localColumn = px.add(rowWidth.mul(0.5)).div(slotWidth);
    const columnIndex = floor(localColumn).clamp(0, columns.sub(1));
    const slot = floor(rowStart.add(columnIndex).add(0.5));
    const rowY = select(twoRows, select(py.lessThan(float(0)), rowSpacing.mul(-0.5), rowSpacing.mul(0.5)), float(0));

    let glyphCode: FNode = float(0);
    for (let i = 0; i < MAX_LABEL_GLYPHS; i++) {
      const attr = glyphs[Math.floor(i / 4)];
      const compIndex = i % 4;
      const comp = compIndex === 0 ? attr.x : compIndex === 1 ? attr.y : compIndex === 2 ? attr.z : attr.w;
      glyphCode = select(equal(slot, float(i)), floor((comp as unknown as FNode).add(0.5)) as FNode, glyphCode);
    }
    const glyphCol = glyphCode.mod(float(ATLAS_COLS));
    const glyphRow = floor(glyphCode.div(float(ATLAS_COLS))).add(float(GLYPH_ROW));

    // Derivatives below use continuous coordinates to avoid mip seams between glyph cells.
    const gx = localColumn.sub(columnIndex).mul(2).sub(1);
    const gy = py.sub(rowY).div(glyphHeight.mul(0.5));
    const inRow = localColumn.greaterThanEqual(float(0)).and(localColumn.lessThan(rowCount));
    const continuousX = px.div(slotWidth).mul(2);
    const smoothGlyph = texture(atlas, vec2(
      glyphCol.add(gx.mul(0.5).add(0.5).clamp(0.015, 0.985)).div(float(ATLAS_COLS)),
      float(1).sub(glyphRow.add(float(0.5).sub(gy.mul(0.5)).clamp(0.015, 0.985)).div(float(ATLAS_ROWS))),
    )).grad(
      vec2(dFdx(continuousX).mul(0.5 / ATLAS_COLS), dFdx(gy).mul(0.5 / ATLAS_ROWS)),
      vec2(dFdy(continuousX).mul(0.5 / ATLAS_COLS), dFdy(gy).mul(0.5 / ATLAS_ROWS)),
    );
    const glyphInside = inRow.select(float(1), float(0))
      .mul(float(1).sub(smoothstep(float(0.98), float(1.04), abs(gy))));
    const glyphInk = smoothstep(float(0.25), float(0.65), smoothGlyph.r).mul(glyphInside);

    const totalHeight = select(twoRows, rowSpacing.add(glyphHeight), glyphHeight);
    const hw = bandWidth.mul(0.5).add(0.065);
    const hh = totalHeight.mul(0.5).add(0.105);
    const bandDistance = roundedBand(px, py, hw, hh, min(hh.mul(0.65), float(0.22)));
    const aa = max(fwidth(bandDistance), float(0.012));
    const border = float(1).sub(smoothstep(aa.negate(), aa, bandDistance.sub(0.035))).mul(facing);
    const band = float(1).sub(smoothstep(aa.negate(), aa, bandDistance)).mul(facing);

    const sphereBase = baseColor.mul(float(0.78).add(facet.mul(0.30)));
    let sphere = mix(sphereBase, inkLight, border);
    sphere = mix(sphere, vec3(0.012, 0.018, 0.022), band);
    sphere = mix(sphere, vec3(1, 1, 0.94), glyphInk.mul(band));
    result = mix(result, sphere, sphereMode);
    coverage = mix(coverage, border, sphereMode);
  }

  return { color: result, coverage };
}

function createHeroModelMaterial(
  model: HeroDieModel,
  uTime: FloatUniform,
  uAlpha: FloatUniform,
  uDieScale: FloatUniform,
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0 });
  const aPrevPos = attribute('aPrevPosScale', 'vec4');
  const aCurrPos = attribute('aCurrPosScale', 'vec4');
  const aPrevQuat = attribute('aPrevQuat', 'vec4');
  const aCurrQuat = attribute('aCurrQuat', 'vec4');
  const aColorPulse = attribute('aInstColorPulse', 'vec4');
  const aMorph = attribute('aMorph', 'vec2');
  const aSpherePos = attribute('aSpherePos', 'vec3');

  const alignedCurrQ = select(dot(aPrevQuat, aCurrQuat).lessThan(float(0)), aCurrQuat.negate(), aCurrQuat);
  const q = normalize(mix(aPrevQuat, alignedCurrQ, uAlpha));
  const qxyz = q.xyz;
  const qw = q.w;
  const sphereBlend = aMorph.x.clamp(0, 1);
  const scaled = mix(positionLocal, aSpherePos, sphereBlend).mul(mix(aPrevPos.w, aCurrPos.w, uAlpha)).mul(uDieScale);
  const tPos = cross(qxyz, scaled).mul(2);
  mat.positionNode = scaled.add(tPos.mul(qw)).add(cross(qxyz, tPos)).add(mix(aPrevPos.xyz, aCurrPos.xyz, uAlpha));

  const localNrm = normalize(mix(normalLocal, normalize(aSpherePos), sphereBlend));
  const tNorm = cross(qxyz, localNrm).mul(2);
  mat.normalNode = localNrm.add(tNorm.mul(qw)).add(cross(qxyz, tNorm));

  const color = texture(model.texture, uv()).rgb;
  mat.colorNode = color;
  const pulseWave = sin(uTime.mul(6)).mul(0.35).add(0.65);
  const glow = aColorPulse.w.mul(pulseWave).mul(0.12).add(aMorph.y.mul(0.5));
  mat.emissiveNode = color.mul(glow.add(0.28));
  return mat;
}

function createInterpolatedDiceMaterial(
  atlas: THREE.Texture,
  uTime: FloatUniform,
  uAlpha: FloatUniform,
  uDieScale: FloatUniform,
  view: LabelView,
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    roughness: 0.36,
    metalness: 0.24,
  });

  const aPrevPos = attribute('aPrevPosScale', 'vec4');
  const aCurrPos = attribute('aCurrPosScale', 'vec4');
  const aPrevQuat = attribute('aPrevQuat', 'vec4');
  const aCurrQuat = attribute('aCurrQuat', 'vec4');
  const aColorPulse = attribute('aInstColorPulse', 'vec4');
  const aMorph = attribute('aMorph', 'vec2');
  const aSpherePos = attribute('aSpherePos', 'vec3');

  const qDot = dot(aPrevQuat, aCurrQuat);
  const alignedCurrQ = select(qDot.lessThan(float(0.0)), aCurrQuat.negate(), aCurrQuat);
  const q = normalize(mix(aPrevQuat, alignedCurrQ, uAlpha));
  const qxyz = q.xyz;
  const qw = q.w;

  const interpPos = mix(aPrevPos.xyz, aCurrPos.xyz, uAlpha);
  const interpScale = mix(aPrevPos.w, aCurrPos.w, uAlpha).mul(uDieScale);

  const sphereBlend = aMorph.x.clamp(0.0, 1.0);
  const localPos = mix(positionLocal, aSpherePos, sphereBlend);
  const sphereNrm = normalize(aSpherePos);
  const localNrm = normalize(mix(normalLocal, sphereNrm, sphereBlend));

  const scaled = localPos.mul(interpScale);
  const tPos = cross(qxyz, scaled).mul(2.0);
  const rotPos = scaled.add(tPos.mul(qw)).add(cross(qxyz, tPos));
  const dieWorld = rotPos.toVarying('vDieWorld') as unknown as VNode;
  const center = interpPos.toVarying('vDieCenter') as unknown as VNode;
  mat.positionNode = rotPos.add(interpPos);

  const tNorm = cross(qxyz, localNrm).mul(2.0);
  const rotNorm = localNrm.add(tNorm.mul(qw)).add(cross(qxyz, localNrm));
  mat.normalNode = rotNorm;

  const labels = diceLabelColor(
    atlas,
    view,
    aColorPulse.xyz as unknown as VNode,
    dieWorld,
    center,
    sphereBlend as unknown as FNode,
    false,
    ...faceBasis(q.xyz as unknown as VNode, q.w as unknown as FNode, 'Live'),
  );
  mat.colorNode = labels.color;

  const pulseWave = sin(uTime.mul(6.0)).mul(0.35).add(0.65);
  const glowStrength = aColorPulse.w.mul(pulseWave).mul(0.35).add(aMorph.y.mul(1.4));
  mat.emissiveNode = vec3(1.0, 0.82, 0.42).mul(glowStrength).mul(float(1).sub(labels.coverage));
  // Apply printed labels after lighting so shadows and highlights cannot wash them out.
  mat.outputNode = vec4(mix(output.rgb, labels.color, labels.coverage), output.a);

  return mat;
}

/**
 * Stamp material for incremental Tier 3 GPU dune rendering: writes jewel-tinted
 * shaded die color to RGB and normalized dune height/depth to Alpha.
 */
function createDuneStampMaterial(atlas: THREE.Texture, view: LabelView): THREE.MeshBasicNodeMaterial {
  const mat = new THREE.MeshBasicNodeMaterial();

  const aCurrPos = attribute('aCurrPosScale', 'vec4');
  const aCurrQuat = attribute('aCurrQuat', 'vec4');
  const aColorPulse = attribute('aInstColorPulse', 'vec4');

  const qxyz = aCurrQuat.xyz;
  const qw = aCurrQuat.w;
  const scaled = positionLocal.mul(aCurrPos.w);
  const tPos = cross(qxyz, scaled).mul(2.0);
  const rotPos = scaled.add(tPos.mul(qw)).add(cross(qxyz, tPos));
  const worldPos = rotPos.add(aCurrPos.xyz);
  mat.positionNode = worldPos;

  const tNorm = cross(qxyz, normalLocal).mul(2.0);
  const worldNorm = normalize(normalLocal.add(tNorm.mul(qw)).add(cross(qxyz, tNorm)));

  const lightDir = normalize(vec3(0.45, 0.82, 0.35));
  const ndl = dot(worldNorm, lightDir).clamp(0.18, 1.0);
  const labels = diceLabelColor(
    atlas,
    view,
    aColorPulse.xyz.mul(ndl) as unknown as VNode,
    rotPos.toVarying('vStampDie') as unknown as VNode,
    aCurrPos.xyz.toVarying('vStampCenter') as unknown as VNode,
    float(0),
    true,
    ...faceBasis(qxyz as unknown as VNode, qw as unknown as FNode, 'Stamp'),
  );
  const heightNorm = worldPos.y.mul(0.18).clamp(0.15, 1.0);
  mat.colorNode = labels.color;
  mat.opacityNode = heightNorm;

  return mat;
}

/**
 * Gemstone-sand composite fragment shader for the Tier 3 baked dune quad:
 * darkens the interior with depth in an oil-painted gradient from dark violet
 * to emerald, and adds specular torch glints on the crests.
 */
function smoothDuneSample(tex: THREE.Texture, width: number, height: number, coord: THREE.Node<'vec2'>) {
  // Cubic B-spline reconstruction with four bilinear samples.
  const size = vec2(width, height);
  const p = coord.mul(size).sub(0.5);
  const i = floor(p);
  const f = p.sub(i);
  const f2 = f.mul(f);
  const f3 = f2.mul(f);
  const w1 = f3.mul(3).sub(f2.mul(6)).add(4).div(6);
  const w2 = f3.mul(-3).add(f2.mul(3)).add(f.mul(3)).add(1).div(6);
  const w3 = f3.div(6);
  const w0 = vec2(1, 1).sub(w1).sub(w2).sub(w3);
  const g0 = w0.add(w1);
  const g1 = w2.add(w3);
  const h0 = i.sub(0.5).add(w1.div(g0)).div(size);
  const h1 = i.add(1.5).add(w3.div(g1)).div(size);
  const a = texture(tex, vec2(h0.x, h0.y));
  const b = texture(tex, vec2(h1.x, h0.y));
  const c = texture(tex, vec2(h0.x, h1.y));
  const d = texture(tex, vec2(h1.x, h1.y));
  return mix(mix(a, b, g1.x), mix(c, d, g1.x), g1.y);
}

function duneDimensions(width: number, height: number): readonly [number, number] {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const requested = Math.max(width * dpr, height * dpr * ARENA_WORLD_W / ARENA_WORLD_D);
  const w = Math.min(MAX_DUNE_W, Math.max(2048, Math.round(requested)));
  return [w, Math.round(w * ARENA_WORLD_D / ARENA_WORLD_W)];
}

function createDuneCompositeMaterial(
  duneTex: THREE.Texture,
  uTime: FloatUniform,
  view: LabelView,
  detailTex: THREE.Texture | null,
): THREE.MeshBasicNodeMaterial {
  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
  });

  const image = duneTex.image as { width: number; height: number };
  let sample: THREE.Node<'vec4'> = smoothDuneSample(duneTex, image.width, image.height, uv());
  if (detailTex) {
    const detailImage = detailTex.image as { width: number; height: number };
    const region = view.detail;
    const wx = uv().x.sub(0.5).mul(ARENA_WORLD_W);
    const wz = float(0.5).sub(uv().y).mul(ARENA_WORLD_D);
    const du = wx.sub(region.x).div(max(region.z, float(0.001))).add(0.5);
    const dv = float(0.5).sub(wz.sub(region.y).div(max(region.w, float(0.001))));
    const edge = min(min(du, float(1).sub(du)), min(dv, float(1).sub(dv)));
    const blend = smoothstep(float(0), float(0.04), edge)
      .mul(region.z.greaterThan(float(0)).select(float(1), float(0)));
    const detail = smoothDuneSample(detailTex, detailImage.width, detailImage.height, vec2(du, dv));
    sample = mix(sample, detail, blend);
  }
  const depthAlpha = sample.a;

  // Oil-painted gemstone-sand gradient: dark violet interior -> rich emerald crests.
  const darkViolet = vec3(0.10, 0.05, 0.19);
  const deepEmerald = vec3(0.07, 0.38, 0.30);
  const warmTorch = vec3(1.0, 0.78, 0.38);

  const interiorShade = mix(darkViolet, deepEmerald, smoothstep(float(0.12), float(0.88), depthAlpha));
  const painted = mix(interiorShade, sample.rgb.mul(1.15), float(0.82));

  // Animated specular torch glints along elevated crests.
  const crestMask = smoothstep(float(0.45), float(0.95), depthAlpha);
  const shimmer = sin(uv().x.mul(52.0)).mul(cos(uv().y.mul(44.0).sub(uTime.mul(2.5))))
    .mul(0.5).add(0.5);
  const glint = pow(shimmer, float(6.0)).mul(crestMask).mul(0.85);

  mat.colorNode = painted.add(warmTorch.mul(glint).mul(0.35));
  mat.opacityNode = smoothstep(float(0.015), float(0.14), depthAlpha);

  return mat;
}

/**
 * Single GPU pass crater carving material: masks out the crater radius in the
 * dune RenderTarget and leaves a dark scorched edge.
 */
function createCraterMaskMaterial(
  uCraterUv: Vec2Uniform,
  uCraterRadiusUv: FloatUniform,
): THREE.MeshBasicNodeMaterial {
  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: false,
    depthTest: false,
    depthWrite: false,
  });

  const dist = length(uv().sub(uCraterUv));
  const inside = float(1.0).sub(smoothstep(uCraterRadiusUv.mul(0.65), uCraterRadiusUv, dist));
  // Blend with destination via alpha: inside crater becomes transparent (0 alpha).
  mat.transparent = true;
  mat.blending = THREE.CustomBlending;
  mat.blendSrc = THREE.ZeroFactor;
  mat.blendDst = THREE.OneMinusSrcAlphaFactor;
  mat.colorNode = vec3(0.0, 0.0, 0.0);
  mat.opacityNode = inside;
  return mat;
}

function makeInstanceAttr(array: Float32Array, itemSize: number): THREE.InstancedBufferAttribute {
  const attr = new THREE.InstancedBufferAttribute(array, itemSize);
  attr.setUsage(THREE.DynamicDrawUsage);
  return attr;
}

function createBucket(
  faceBucket: number,
  baseGeom: THREE.BufferGeometry,
  material: THREE.Material,
  initialCapacity: number,
): InstancedBucket {
  const geom = new THREE.InstancedBufferGeometry();
  const posAttr = baseGeom.getAttribute('position');
  const normAttr = baseGeom.getAttribute('normal');
  const uvAttr = baseGeom.getAttribute('uv');
  const spherePos = baseGeom.getAttribute('aSpherePos');
  const sphereNrm = baseGeom.getAttribute('aSphereNormal');
  geom.setAttribute('position', posAttr.clone());
  if (normAttr) geom.setAttribute('normal', normAttr.clone());
  if (uvAttr) geom.setAttribute('uv', uvAttr.clone());
  if (spherePos) geom.setAttribute('aSpherePos', spherePos.clone());
  if (sphereNrm) geom.setAttribute('aSphereNormal', sphereNrm.clone());

  const cap = Math.max(64, initialCapacity);
  const prevPosScale = new Float32Array(cap * 4);
  const currPosScale = new Float32Array(cap * 4);
  const prevQuat = new Float32Array(cap * 4);
  const currQuat = new Float32Array(cap * 4);
  const colorPulse = new Float32Array(cap * 4);
  const morph = new Float32Array(cap * 2);
  const labelInfo = new Float32Array(cap * 2);
  const glyphs = new Float32Array(cap * 20);

  const prevPosAttr = makeInstanceAttr(prevPosScale, 4);
  const currPosAttr = makeInstanceAttr(currPosScale, 4);
  const prevQuatAttr = makeInstanceAttr(prevQuat, 4);
  const currQuatAttr = makeInstanceAttr(currQuat, 4);
  const colorPulseAttr = makeInstanceAttr(colorPulse, 4);
  const morphAttr = makeInstanceAttr(morph, 2);
  const labelInfoAttr = makeInstanceAttr(labelInfo, 2);
  const glyphAttrs: THREE.InstancedBufferAttribute[] = [];
  for (let g = 0; g < 5; g++) {
    const slice = g === 0 ? glyphs.subarray(0, cap * 4) : new Float32Array(cap * 4);
    glyphAttrs.push(makeInstanceAttr(slice, 4));
  }
  // Copy the first slice into the shared glyph store layout: five groups of four codes.
  glyphs.set(glyphAttrs[0].array as Float32Array, 0);

  geom.setAttribute('aPrevPosScale', prevPosAttr);
  geom.setAttribute('aCurrPosScale', currPosAttr);
  geom.setAttribute('aPrevQuat', prevQuatAttr);
  geom.setAttribute('aCurrQuat', currQuatAttr);
  geom.setAttribute('aInstColorPulse', colorPulseAttr);
  geom.setAttribute('aMorph', morphAttr);
  geom.setAttribute('aLabelInfo', labelInfoAttr);
  for (let g = 0; g < 5; g++) geom.setAttribute('aGlyph' + g, glyphAttrs[g]);
  geom.instanceCount = 0;

  const mesh = new THREE.Mesh(geom, material);
  mesh.frustumCulled = false;
  mesh.visible = false;

  const col = colorForFaceBucket(faceBucket);
  return {
    faceBucket,
    colorR: col[0],
    colorG: col[1],
    colorB: col[2],
    mesh,
    geom,
    prevPosScale,
    currPosScale,
    prevQuat,
    currQuat,
    colorPulse,
    morph,
    labelInfo,
    glyphs,
    prevPosAttr,
    currPosAttr,
    prevQuatAttr,
    currQuatAttr,
    colorPulseAttr,
    morphAttr,
    labelInfoAttr,
    glyphAttrs,
    capacity: cap,
    count: 0,
    partialUploads: false,
    sphereLabels: faceBucket === SPHERE_FACE_BUCKET,
  };
}

type UploadRange = { start: number; count: number };

/**
 * Three.js uploads DynamicDrawUsage attributes on every render.
 * Static attributes upload only when needsUpdate changes their version.
 * Reuse descriptor objects so partial updates don't allocate every tick.
 */
function preparePartialAttribute(attr: THREE.InstancedBufferAttribute): void {
  attr.setUsage(THREE.StaticDrawUsage);
  const pool: UploadRange[] = [];
  for (let i = 0; i < MAX_UPLOAD_RANGES; i++) pool.push({ start: 0, count: 0 });
  attr.addUpdateRange = (start: number, count: number): void => {
    if (count <= 0) return;
    const ranges = attr.updateRanges;
    const n = ranges.length;
    if (n > 0) {
      const last = ranges[n - 1];
      if (start >= last.start && start <= last.start + last.count + 16) {
        last.count = Math.max(last.start + last.count, start + count) - last.start;
        return;
      }
      for (let i = 0; i < n - 1; i++) {
        const range = ranges[i];
        if (start >= range.start && start <= range.start + range.count) {
          range.count = Math.max(range.start + range.count, start + count) - range.start;
          return;
        }
      }
      if (n >= MAX_UPLOAD_RANGES) {
        let lo = start;
        let hi = start + count;
        for (let i = 0; i < n; i++) {
          lo = Math.min(lo, ranges[i].start);
          hi = Math.max(hi, ranges[i].start + ranges[i].count);
        }
        ranges.length = 1;
        ranges[0].start = lo;
        ranges[0].count = hi - lo;
        return;
      }
    }
    let range = pool[0];
    for (let i = 0; i < pool.length; i++) {
      let used = false;
      for (let j = 0; j < n; j++) {
        if (ranges[j] === pool[i]) { used = true; break; }
      }
      if (!used) { range = pool[i]; break; }
    }
    range.start = start;
    range.count = count;
    ranges.push(range);
  };
}

function preparePartialBucket(bucket: InstancedBucket): void {
  bucket.partialUploads = true;
  preparePartialAttribute(bucket.prevPosAttr);
  preparePartialAttribute(bucket.currPosAttr);
  preparePartialAttribute(bucket.prevQuatAttr);
  preparePartialAttribute(bucket.currQuatAttr);
  preparePartialAttribute(bucket.colorPulseAttr);
  preparePartialAttribute(bucket.morphAttr);
  preparePartialAttribute(bucket.labelInfoAttr);
  for (let g = 0; g < bucket.glyphAttrs.length; g++) bucket.glyphAttrs[g].setUsage(THREE.DynamicDrawUsage);
  bucket.labelInfoAttr.setUsage(THREE.DynamicDrawUsage);
}

function writeVec4(
  attr: THREE.InstancedBufferAttribute,
  array: Float32Array,
  dst: number,
  x: number,
  y: number,
  z: number,
  w: number,
): number {
  const fx = Math.fround(x);
  const fy = Math.fround(y);
  const fz = Math.fround(z);
  const fw = Math.fround(w);
  if (array[dst] === fx && array[dst + 1] === fy && array[dst + 2] === fz && array[dst + 3] === fw) return 0;
  array[dst] = fx;
  array[dst + 1] = fy;
  array[dst + 2] = fz;
  array[dst + 3] = fw;
  attr.addUpdateRange(dst, 4);
  return 16;
}

function commitAttribute(attr: THREE.InstancedBufferAttribute): void {
  if (attr.updateRanges.length > 0) attr.needsUpdate = true;
}

function commitBucket(bucket: InstancedBucket): void {
  bucket.geom.instanceCount = bucket.count;
  bucket.mesh.visible = bucket.count > 0;
  commitAttribute(bucket.prevPosAttr);
  commitAttribute(bucket.currPosAttr);
  commitAttribute(bucket.prevQuatAttr);
  commitAttribute(bucket.currQuatAttr);
  commitAttribute(bucket.colorPulseAttr);
  commitAttribute(bucket.morphAttr);
  commitAttribute(bucket.labelInfoAttr);
  for (let g = 0; g < bucket.glyphAttrs.length; g++) commitAttribute(bucket.glyphAttrs[g]);
}

function clearRenderedBucket(bucket: InstancedBucket): void {
  // Three.js doesn't clear update ranges when it first creates a GPU buffer.
  if (!bucket.mesh.visible) return;
  bucket.prevPosAttr.clearUpdateRanges();
  bucket.currPosAttr.clearUpdateRanges();
  bucket.prevQuatAttr.clearUpdateRanges();
  bucket.currQuatAttr.clearUpdateRanges();
  bucket.colorPulseAttr.clearUpdateRanges();
  bucket.morphAttr.clearUpdateRanges();
  bucket.labelInfoAttr.clearUpdateRanges();
  for (let g = 0; g < bucket.glyphAttrs.length; g++) bucket.glyphAttrs[g].clearUpdateRanges();
}

function ensureBucketCapacity(bucket: InstancedBucket, needed: number): void {
  if (needed <= bucket.capacity) return;
  const nextCap = Math.max(needed + 1024, Math.ceil(bucket.capacity * 1.6));
  const nextPrevPos = new Float32Array(nextCap * 4);
  const nextCurrPos = new Float32Array(nextCap * 4);
  const nextPrevQuat = new Float32Array(nextCap * 4);
  const nextCurrQuat = new Float32Array(nextCap * 4);
  const nextColor = new Float32Array(nextCap * 4);
  const nextMorph = new Float32Array(nextCap * 2);
  const nextLabel = new Float32Array(nextCap * 2);
  nextPrevPos.set(bucket.prevPosScale);
  nextCurrPos.set(bucket.currPosScale);
  nextPrevQuat.set(bucket.prevQuat);
  nextCurrQuat.set(bucket.currQuat);
  nextColor.set(bucket.colorPulse);
  nextMorph.set(bucket.morph);
  nextLabel.set(bucket.labelInfo);

  bucket.prevPosScale = nextPrevPos;
  bucket.currPosScale = nextCurrPos;
  bucket.prevQuat = nextPrevQuat;
  bucket.currQuat = nextCurrQuat;
  bucket.colorPulse = nextColor;
  bucket.morph = nextMorph;
  bucket.labelInfo = nextLabel;
  bucket.capacity = nextCap;

  bucket.prevPosAttr = new THREE.InstancedBufferAttribute(nextPrevPos, 4);
  bucket.currPosAttr = new THREE.InstancedBufferAttribute(nextCurrPos, 4);
  bucket.prevQuatAttr = new THREE.InstancedBufferAttribute(nextPrevQuat, 4);
  bucket.currQuatAttr = new THREE.InstancedBufferAttribute(nextCurrQuat, 4);
  bucket.colorPulseAttr = new THREE.InstancedBufferAttribute(nextColor, 4);
  bucket.morphAttr = new THREE.InstancedBufferAttribute(nextMorph, 2);
  bucket.labelInfoAttr = new THREE.InstancedBufferAttribute(nextLabel, 2);
  const nextGlyphAttrs: THREE.InstancedBufferAttribute[] = [];
  for (let g = 0; g < 5; g++) {
    const nextGlyph = new Float32Array(nextCap * 4);
    nextGlyph.set(bucket.glyphAttrs[g].array as Float32Array);
    nextGlyphAttrs.push(new THREE.InstancedBufferAttribute(nextGlyph, 4));
  }
  bucket.glyphAttrs = nextGlyphAttrs;
  bucket.prevPosAttr.setUsage(THREE.DynamicDrawUsage);
  bucket.currPosAttr.setUsage(THREE.DynamicDrawUsage);
  bucket.prevQuatAttr.setUsage(THREE.DynamicDrawUsage);
  bucket.currQuatAttr.setUsage(THREE.DynamicDrawUsage);
  bucket.colorPulseAttr.setUsage(THREE.DynamicDrawUsage);
  bucket.morphAttr.setUsage(THREE.DynamicDrawUsage);
  bucket.labelInfoAttr.setUsage(THREE.DynamicDrawUsage);
  for (let g = 0; g < 5; g++) bucket.glyphAttrs[g].setUsage(THREE.DynamicDrawUsage);

  bucket.geom.setAttribute('aPrevPosScale', bucket.prevPosAttr);
  bucket.geom.setAttribute('aCurrPosScale', bucket.currPosAttr);
  bucket.geom.setAttribute('aPrevQuat', bucket.prevQuatAttr);
  bucket.geom.setAttribute('aCurrQuat', bucket.currQuatAttr);
  bucket.geom.setAttribute('aInstColorPulse', bucket.colorPulseAttr);
  bucket.geom.setAttribute('aMorph', bucket.morphAttr);
  bucket.geom.setAttribute('aLabelInfo', bucket.labelInfoAttr);
  for (let g = 0; g < 5; g++) bucket.geom.setAttribute('aGlyph' + g, bucket.glyphAttrs[g]);
  if (bucket.partialUploads) preparePartialBucket(bucket);
}

/**
 * Three.js WebGPU renderer (with automatic WebGL2 fallback) implementing:
 * - Extensible geometry-bucket instancing (1 draw call per active faceBucket)
 *   with GPU interpolation (60 Hz -> 120/144/240 Hz) and GPU quaternion rotation.
 * - High-res offscreen GPU RenderTarget for the Tier 3 baked dune, stamped
 *   incrementally from newlySettledCount with no clear, composited with the
 *   gemstone-sand violet-to-emerald shader + specular torch glints.
 * - Single GPU pass detonateDuneCrater() and resetRoom().
 * - Toggleable Act 3 GPU particle fluid (WebGPU compute + WebGL2 fallback).
 * - Zero-GC hot loop with CPU submit and GPU timestamp measurement.
 */
export class DiceRenderer {
  private readonly renderer: THREE.WebGPURenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly atlas: THREE.CanvasTexture;
  private readonly dieMat: THREE.MeshStandardNodeMaterial;
  private readonly heroMaterials: Array<THREE.MeshStandardNodeMaterial | undefined> = [];
  private readonly stampMat: THREE.MeshBasicNodeMaterial;

  private readonly labelView: LabelView = {
    right: makeVec3Uniform(1, 0, 0),
    up: makeVec3Uniform(0, 1, 0),
    pixels: makeFloatUniform(900),
    detail: makeVec4Uniform(),
    stampCap: makeFloatUniform(1),
  };
  private readonly uTime = makeFloatUniform(0);
  private readonly uAlpha = makeFloatUniform(1);

  // Extensible geometry-bucket registries (direct O(1) lookup by faceBucket, zero Map allocations in hot loop).
  private readonly buckets = new BucketManager();
  private readonly visibleSlots = new Uint8Array(64);
  private readonly slotFaces = new Int32Array(64);
  private cameraLocked = false;
  private readonly morphIds = new Int32Array(1024);
  private readonly morphFrom = new Uint16Array(1024);
  private readonly morphTo = new Uint16Array(1024);
  private readonly morphAge = new Float32Array(1024);
  private morphCount = 0;
  private readonly glyphScratch = new Uint8Array(20);
  private readonly tier1Group = new THREE.Group();
  private readonly tier2Group = new THREE.Group();
  private readonly tier1Buckets: InstancedBucket[] = [];
  private readonly tier2Buckets: InstancedBucket[] = [];
  private readonly stampBuckets: InstancedBucket[] = [];

  // Tier 3 offscreen GPU dune RenderTarget + stamp/carve scenes.
  private readonly duneDetail: DuneDetail;
  private readonly detailRay = new THREE.Vector3();
  private readonly detailClearColor = new THREE.Color();
  private duneTarget: THREE.RenderTarget;
  private readonly duneStampScene = new THREE.Scene();
  private readonly duneStampCamera: THREE.OrthographicCamera;
  private readonly duneCarveScene = new THREE.Scene();
  private readonly duneCarveCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  private readonly uCraterUv = makeVec2Uniform(0.5, 0.5);
  private readonly uCraterRadiusUv = makeFloatUniform(0.12);
  private readonly duneQuad: THREE.Mesh;
  private duneCompositeMat: THREE.MeshBasicNodeMaterial;
  private bakedCount = 0;

  // Fluid layer (WebGPU compute or WebGL2 vertex-shader flow field).
  private fluidMesh: THREE.Mesh | null = null;
  private fluidComputeNode: unknown = null;
  private fluidParticleCount: number;
  private fluidEnabled: boolean;
  private readonly uFluidLevel = makeFloatUniform(0.0);
  private readonly uFluidDt = makeFloatUniform(0.016);
  private readonly uFluidFlow = makeFloatUniform(0.0);
  private readonly uDieScale = makeFloatUniform(1.0);
  private fluidFlowRate = 0;
  private fluidFlowPhase = 0;
  private readonly uCraterPos = uniform(new THREE.Vector3(0, -100, 0));
  private readonly uCraterStrength = makeFloatUniform(0.0);

  // Zero-GC preallocated SoA pool for melting hero dice.
  private meltCount = 0;
  private readonly meltPx = new Float32Array(MAX_MELT);
  private readonly meltPy = new Float32Array(MAX_MELT);
  private readonly meltPz = new Float32Array(MAX_MELT);
  private readonly meltQx = new Float32Array(MAX_MELT);
  private readonly meltQy = new Float32Array(MAX_MELT);
  private readonly meltQz = new Float32Array(MAX_MELT);
  private readonly meltQw = new Float32Array(MAX_MELT);
  private readonly meltBucket = new Uint16Array(MAX_MELT);
  private readonly meltAge = new Float32Array(MAX_MELT);

  private backend: RendererBackendKind = 'webgl2';
  private gpuInfo = 'unknown';
  private elapsed = 0;
  private lastPackedTick = -1;
  private lastPackedElapsed = 0;
  private disposed = false;

  // Mutated in place every frame (zero allocations).
  private readonly stats: DiceRenderStats = {
    backend: 'webgl2',
    gpuInfo: 'unknown',
    drawCalls: 0,
    triangles: 0,
    tier1Count: 0,
    tier2Count: 0,
    bakedCount: 0,
    fluidParticles: 0,
    fluidEnabled: false,
    meltingCount: 0,
    uploadMs: 0,
    uploadBytes: 0,
    submitMs: 0,
    totalCpuMs: 0,
    gpuMs: null,
    duneTargetWidth: 0,
    duneTargetHeight: 0,
    livePolyBuckets: 0,
    sphereDice: 0,
    morphingDice: 0,
  };

  private constructor(options: DiceRendererOptions, renderer: THREE.WebGPURenderer) {
    this.renderer = renderer;
    this.fluidEnabled = options.fluidEnabled ?? false;
    this.fluidParticleCount = Math.max(1000, Math.trunc(options.fluidParticleCount ?? 100_000));

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b0c12);
    this.scene.fog = new THREE.FogExp2(0x0b0c12, 0.012);

    this.camera = new THREE.PerspectiveCamera(44, options.width / Math.max(1, options.height), 0.5, 220);
    this.camera.position.set(0, 26, 30);
    this.camera.lookAt(0, 1.5, 0);

    const hemi = new THREE.HemisphereLight(0xd8e4ff, 0x261a14, 0.9);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffdca8, 2.2);
    key.position.set(14, 30, 16);
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0x52e5b7, 1.0);
    rim.position.set(-18, 12, -16);
    this.scene.add(rim);

    // Arena floor base.
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(ARENA_WORLD_W, ARENA_WORLD_D),
      new THREE.MeshStandardNodeMaterial({ color: 0x151822, roughness: 0.88, metalness: 0.1 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.02;
    this.scene.add(floor);

    this.atlas = createDiceAtlasTexture();
    this.dieMat = createInterpolatedDiceMaterial(this.atlas, this.uTime, this.uAlpha, this.uDieScale, this.labelView);
    this.stampMat = createDuneStampMaterial(this.atlas, this.labelView);

    // Tier 3 offscreen GPU RenderTarget matching the arena aspect ratio.
    const [duneW, duneH] = duneDimensions(options.width, options.height);
    this.duneTarget = this.createDuneTarget(duneW, duneH);
    this.stats.duneTargetWidth = duneW;
    this.stats.duneTargetHeight = duneH;

    // Top-down orthographic camera framing the arena for Tier 3 GPU stamping.
    this.duneStampCamera = new THREE.OrthographicCamera(
      -ARENA_WORLD_W * 0.5,
      ARENA_WORLD_W * 0.5,
      ARENA_WORLD_D * 0.5,
      -ARENA_WORLD_D * 0.5,
      0.1,
      60,
    );
    this.duneStampCamera.position.set(0, 30, 0);
    this.duneStampCamera.lookAt(0, 0, 0);

    // Single-pass crater mask scene.
    this.duneCarveCamera.position.set(0, 0, 2);
    const carveMat = createCraterMaskMaterial(this.uCraterUv, this.uCraterRadiusUv);
    const carveQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), carveMat);
    this.duneCarveScene.add(carveQuad);
    this.duneDetail = new DuneDetail(this.stampMat, (region, crater) => {
      const r = uniform(region);
      const c = uniform(crater);
      const x = r.x.add(uv().x.sub(0.5).mul(r.z));
      const z = r.y.sub(uv().y.sub(0.5).mul(r.w));
      const dist = length(vec2(x.sub(c.x).div(ARENA_WORLD_W), z.sub(c.y).div(ARENA_WORLD_D)));
      const radius = max(c.z.div(ARENA_WORLD_W), float(0.02));
      const inside = float(1).sub(smoothstep(radius.mul(0.65), radius, dist));
      const material = createCraterMaskMaterial(this.uCraterUv, this.uCraterRadiusUv);
      material.opacityNode = inside;
      return { material };
    });

    // Composite quad rendered behind the rim-lit hero layer.
    this.duneCompositeMat = createDuneCompositeMaterial(this.duneTarget.texture, this.uTime, this.labelView, null);
    this.duneQuad = new THREE.Mesh(new THREE.PlaneGeometry(ARENA_WORLD_W, ARENA_WORLD_D), this.duneCompositeMat);
    this.duneQuad.rotation.x = -Math.PI / 2;
    this.duneQuad.position.y = 0.04;
    this.scene.add(this.duneQuad);

    // Buckets are created lazily the first time a face count appears.
    this.ensureFaceBucket(6);

    this.scene.add(this.tier1Group);
    this.scene.add(this.tier2Group);
  }

  private createDuneTarget(w: number, h: number): THREE.RenderTarget {
    return new THREE.RenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
    });
  }

  /**
   * Registers a geometry bucket on demand so future face counts (up to d1000+)
   * require zero changes to the rendering loop.
   */
  ensureFaceBucket(faceBucket: number): number {
    const slot = this.buckets.assign(faceBucket);
    if (slot < this.tier1Buckets.length) {
      const current = this.slotFaces[slot];
      const wanted = this.buckets.slotFace(slot);
      if (current !== wanted) this.rebuildSlotGeometry(slot, wanted);
      return slot;
    }
    const wanted = this.buckets.slotFace(slot);
    const baseGeom = createGeometryForBucket(wanted, 0.52);
    const b1 = createBucket(wanted, baseGeom, this.dieMat, 1024);
    const b2 = createBucket(wanted, baseGeom, this.dieMat, 28_000);
    const bStamp = createBucket(wanted, baseGeom, this.stampMat, 512);
    preparePartialBucket(b1);
    preparePartialBucket(b2);
    this.tier1Buckets.push(b1);
    this.tier2Buckets.push(b2);
    this.stampBuckets.push(bStamp);
    this.tier1Group.add(b1.mesh);
    this.tier2Group.add(b2.mesh);
    this.duneStampScene.add(bStamp.mesh);
    this.slotFaces[slot] = wanted;
    baseGeom.dispose();
    return slot;
  }

  private rebuildSlotGeometry(slot: number, wanted: number): void {
    const baseGeom = createGeometryForBucket(wanted, 0.52);
    const buckets = [this.tier1Buckets[slot], this.tier2Buckets[slot], this.stampBuckets[slot]];
    for (const bucket of buckets) {
      const old = bucket.geom;
      const geom = new THREE.InstancedBufferGeometry();
      for (const name of ['position', 'normal', 'uv', 'aSpherePos', 'aSphereNormal']) {
        const attr = baseGeom.getAttribute(name);
        if (attr) geom.setAttribute(name, attr.clone());
      }
      geom.setAttribute('aPrevPosScale', bucket.prevPosAttr);
      geom.setAttribute('aCurrPosScale', bucket.currPosAttr);
      geom.setAttribute('aPrevQuat', bucket.prevQuatAttr);
      geom.setAttribute('aCurrQuat', bucket.currQuatAttr);
      geom.setAttribute('aInstColorPulse', bucket.colorPulseAttr);
      geom.setAttribute('aMorph', bucket.morphAttr);
      geom.setAttribute('aLabelInfo', bucket.labelInfoAttr);
      for (let g = 0; g < 5; g++) geom.setAttribute('aGlyph' + g, bucket.glyphAttrs[g]);
      geom.instanceCount = 0;
      bucket.geom = geom;
      bucket.mesh.geometry = geom;
      bucket.faceBucket = wanted;
      const col = colorForFaceBucket(wanted);
      bucket.colorR = col[0];
      bucket.colorG = col[1];
      bucket.colorB = col[2];
      bucket.sphereLabels = wanted === SPHERE_FACE_BUCKET;
      bucket.heroRequested = false;
      bucket.heroModel = false;
      old.dispose();
    }
    this.tier1Buckets[slot].mesh.material = this.dieMat;
    this.slotFaces[slot] = wanted;
    baseGeom.dispose();
  }

  private requestHeroModels(): void {
    for (let slot = 0; slot < this.tier1Buckets.length; slot++) {
      const bucket = this.tier1Buckets[slot];
      if (bucket.count === 0 || bucket.heroRequested) continue;
      bucket.heroRequested = true;
      const faces = bucket.faceBucket;
      requestHeroDieModel(faces, (model) => {
        if (this.disposed || bucket.faceBucket !== faces || bucket.heroModel) return;
        let material = this.heroMaterials[faces];
        if (!material) {
          material = createHeroModelMaterial(model, this.uTime, this.uAlpha, this.uDieScale);
          this.heroMaterials[faces] = material;
        }
        const old = bucket.geom;
        const geom = new THREE.InstancedBufferGeometry();
        geom.setIndex(model.geometry.index);
        for (const name of ['position', 'normal', 'uv', 'aSpherePos']) {
          geom.setAttribute(name, model.geometry.getAttribute(name));
        }
        geom.setAttribute('aPrevPosScale', bucket.prevPosAttr);
        geom.setAttribute('aCurrPosScale', bucket.currPosAttr);
        geom.setAttribute('aPrevQuat', bucket.prevQuatAttr);
        geom.setAttribute('aCurrQuat', bucket.currQuatAttr);
        geom.setAttribute('aInstColorPulse', bucket.colorPulseAttr);
        geom.setAttribute('aMorph', bucket.morphAttr);
        geom.setAttribute('aLabelInfo', bucket.labelInfoAttr);
        for (let g = 0; g < 5; g++) geom.setAttribute('aGlyph' + g, bucket.glyphAttrs[g]);
        geom.instanceCount = bucket.count;
        bucket.geom = geom;
        bucket.mesh.geometry = geom;
        bucket.mesh.material = material;
        bucket.heroModel = true;
        old.dispose();
      });
    }
  }

  static async create(options: DiceRendererOptions): Promise<DiceRenderer> {
    const forceWebGL = options.preferredBackend === 'webgl2';
    const renderer = new THREE.WebGPURenderer({
      canvas: options.canvas,
      antialias: true,
      forceWebGL,
      trackTimestamp: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(options.width, options.height, false);
    await renderer.init();

    const instance = new DiceRenderer(options, renderer);
    const backendObj = renderer.backend as unknown as { isWebGPUBackend?: boolean; gl?: WebGL2RenderingContext };
    instance.backend = backendObj.isWebGPUBackend ? 'webgpu' : 'webgl2';
    instance.gpuInfo = await instance.detectGpuInfo(backendObj);
    instance.resetRoom();
    instance.buildFluidLayer(instance.fluidParticleCount);
    return instance;
  }

  private async detectGpuInfo(backendObj: { isWebGPUBackend?: boolean; gl?: WebGL2RenderingContext }): Promise<string> {
    if (backendObj.isWebGPUBackend) {
      try {
        const nav = navigator as Navigator & {
          gpu?: { requestAdapter(): Promise<{ info?: { vendor?: string; architecture?: string; device?: string; description?: string } } | null> };
        };
        const adapter = await nav.gpu?.requestAdapter();
        const info = adapter?.info;
        if (info) {
          const parts = [info.vendor, info.architecture, info.device, info.description].filter(Boolean);
          if (parts.length > 0) return parts.join(' / ');
        }
      } catch {
        // Ignore adapter query failure.
      }
      return 'WebGPU adapter (info unavailable)';
    }

    const gl = backendObj.gl ?? (this.renderer.domElement.getContext('webgl2') as WebGL2RenderingContext | null);
    if (gl) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (ext) {
        const r = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
        const v = gl.getParameter(ext.UNMASKED_VENDOR_WEBGL);
        if (r || v) return (String(v ?? '') + ' / ' + String(r ?? '')).trim();
      }
      const fallback = gl.getParameter(gl.RENDERER);
      if (fallback) return String(fallback);
    }
    return 'WebGL2 (renderer info unavailable)';
  }

  private buildFluidLayer(count: number): void {
    if (this.fluidMesh) {
      this.scene.remove(this.fluidMesh);
      this.fluidMesh.geometry.dispose();
      (this.fluidMesh.material as THREE.Material).dispose();
      this.fluidMesh = null;
      this.fluidComputeNode = null;
    }

    this.fluidParticleCount = Math.max(1000, Math.trunc(count));
    const n = this.fluidParticleCount;

    const baseGlint = new THREE.OctahedronGeometry(0.11, 0);
    const geom = new THREE.InstancedBufferGeometry();
    geom.setAttribute('position', baseGlint.getAttribute('position').clone());
    geom.setAttribute('normal', baseGlint.getAttribute('normal').clone());
    geom.instanceCount = n;
    baseGlint.dispose();

    if (this.backend === 'webgpu') {
      const initPos = new Float32Array(n * 4);
      const initVel = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) {
        const s1 = Math.sin(i * 12.9898) * 43758.5453;
        const s2 = Math.sin(i * 78.233) * 43758.5453;
        const u = s1 - Math.floor(s1);
        const v = s2 - Math.floor(s2);
        const angle = u * Math.PI * 2;
        const rad = Math.sqrt(v) * 18;
        initPos[i * 4] = Math.cos(angle) * rad;
        initPos[i * 4 + 1] = 0.12 + (i % 17) * 0.03;
        initPos[i * 4 + 2] = Math.sin(angle) * rad * 0.78;
        initPos[i * 4 + 3] = (i % 1000) / 1000;

        initVel[i * 4] = -Math.sin(angle) * 2.2;
        initVel[i * 4 + 1] = 0;
        initVel[i * 4 + 2] = Math.cos(angle) * 2.2;
        initVel[i * 4 + 3] = u;
      }

      const posBuf = new THREE.StorageInstancedBufferAttribute(initPos, 4);
      const velBuf = new THREE.StorageInstancedBufferAttribute(initVel, 4);
      const posStorage = storage(posBuf, 'vec4');
      const velStorage = storage(velBuf, 'vec4');

      const uTime = this.uTime;
      const uDt = this.uFluidDt;
      const uLevel = this.uFluidLevel;
      const uCraterPos = this.uCraterPos;
      const uCraterStrength = this.uCraterStrength;

      const updateFluid = Fn(() => {
        const p = posStorage.element(instanceIndex).toVar();
        const v = velStorage.element(instanceIndex).toVar();

        const swirlX = p.z.negate().mul(0.28).add(sin(p.z.mul(0.35).add(uTime.mul(1.8))).mul(1.4));
        const swirlZ = p.x.mul(0.28).add(cos(p.x.mul(0.35).sub(uTime.mul(1.6))).mul(1.4));
        const pullX = p.x.negate().mul(0.06);
        const pullZ = p.z.negate().mul(0.08);

        const cdx = p.x.sub(uCraterPos.x);
        const cdz = p.z.sub(uCraterPos.z);
        const cDist2 = cdx.mul(cdx).add(cdz.mul(cdz)).add(0.8);
        const craterPush = uCraterStrength.div(cDist2);

        const nextVx = v.x.mul(0.94).add(swirlX.add(pullX).add(cdx.mul(craterPush)).mul(uDt));
        const nextVz = v.z.mul(0.94).add(swirlZ.add(pullZ).add(cdz.mul(craterPush)).mul(uDt));

        const nx = p.x.add(nextVx.mul(uDt));
        const nz = p.z.add(nextVz.mul(uDt));
        const waveY = sin(nx.mul(0.38).add(uTime.mul(3.1)))
          .mul(cos(nz.mul(0.42).sub(uTime.mul(2.4))))
          .mul(0.28)
          .add(0.18)
          .add(uLevel.mul(1.3));

        posStorage.element(instanceIndex).assign(vec4(nx, waveY, nz, p.w));
        velStorage.element(instanceIndex).assign(vec4(nextVx, float(0), nextVz, v.w));
      });

      this.fluidComputeNode = updateFluid().compute(n);

      const mat = new THREE.MeshBasicNodeMaterial();
      const pNode = posStorage.element(instanceIndex);
      const vNode = velStorage.element(instanceIndex);
      const scaleNode = float(0.65).add(uLevel.mul(0.65));
      mat.positionNode = positionLocal.mul(scaleNode).add(pNode.xyz);

      const glint = sin(uTime.mul(9.0).add(pNode.w.mul(30.0))).mul(0.35).add(0.65);
      const baseCol = vec3(0.28, 0.85, 0.72).mul(float(1.0).sub(vNode.w)).add(vec3(0.98, 0.74, 0.28).mul(vNode.w));
      mat.colorNode = baseCol.mul(glint);

      this.fluidMesh = new THREE.Mesh(geom, mat);
    } else {
      // Dense conical angle-of-repose sand/gemstone dune matching the dice pile footprint.
      // Grains cascade while `uFluidFlow` advances and settle completely still when idle.
      const seeds = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) {
        const s1 = Math.sin(i * 12.9898) * 43758.5453;
        const s2 = Math.sin(i * 78.233) * 43758.5453;
        const s3 = Math.sin(i * 39.425) * 43758.5453;
        const u = s1 - Math.floor(s1);
        const v = s2 - Math.floor(s2);
        const w = s3 - Math.floor(s3);
        seeds[i * 4] = u * Math.PI * 2;
        seeds[i * 4 + 1] = Math.pow(v, 0.56) * 10.6;
        seeds[i * 4 + 2] = w;
        seeds[i * 4 + 3] = (i % 7) / 7;
      }
      geom.setAttribute('aFluidSeed', new THREE.InstancedBufferAttribute(seeds, 4));

      const aSeed = attribute('aFluidSeed', 'vec4');
      const uFlow = this.uFluidFlow;
      const uLevel = this.uFluidLevel;

      const slide = sin(uFlow.mul(1.1).add(aSeed.z.mul(10.0))).mul(0.24).mul(uLevel);
      const rad = aSeed.y.add(slide).clamp(0.0, 11.4);
      const angle = aSeed.x.add(uFlow.mul(0.06).mul(float(1.0).sub(rad.div(12.0))));
      const fx = cos(angle).mul(rad);
      const fz = sin(angle).mul(rad).mul(0.72);

      // Conical sand dune mound with natural repose slope + subtle grain height
      const normR = rad.div(11.2).clamp(0.0, 1.0);
      const mound = float(1.0).sub(normR).pow(1.45).mul(float(0.6).add(uLevel.mul(3.8)));
      const fy = mound.add(aSeed.z.mul(0.22)).add(0.05);

      const mat = new THREE.MeshBasicNodeMaterial();
      const scaleNode = float(1.35).add(uLevel.mul(0.95));
      mat.positionNode = positionLocal.mul(scaleNode).add(vec3(fx, fy, fz));

      // Cohesive warm bone / antique-gold / subtle emerald sand palette with conical top-shading
      const topShade = float(0.42).add(mound.mul(0.22)).clamp(0.36, 1.05);
      const boneCol = vec3(0.84, 0.76, 0.60);
      const emeraldCol = vec3(0.28, 0.76, 0.54);
      const goldCol = vec3(0.92, 0.76, 0.38);
      const mix1 = boneCol.mul(float(1.0).sub(aSeed.w.mul(0.55))).add(emeraldCol.mul(aSeed.w.mul(0.55)));
      const baseCol = mix1.mul(0.84).add(goldCol.mul(0.16));
      mat.colorNode = baseCol.mul(topShade);

      this.fluidMesh = new THREE.Mesh(geom, mat);
    }

    this.fluidMesh.frustumCulled = false;
    this.fluidMesh.visible = this.fluidEnabled;
    this.scene.add(this.fluidMesh);
  }

  getBackend(): RendererBackendKind {
    return this.backend;
  }

  getGpuInfo(): string {
    return this.gpuInfo;
  }

  getStats(): DiceRenderStats {
    return this.stats;
  }

  setFluidEnabled(enabled: boolean): void {
    this.fluidEnabled = enabled;
    if (this.fluidMesh) this.fluidMesh.visible = enabled;
  }

  /** Smoothly scales 3D dice down into sand-grain size as total spawned count grows. */
  setDieScaleMultiplier(scale: number): void {
    this.uDieScale.value = Math.max(0.18, Math.min(1.25, scale));
  }

  /** Sets sand/fluid avalanche flow speed (1 = actively pouring, 0 = settled completely still). */
  setFluidFlowRate(rate: number): void {
    this.fluidFlowRate = Math.max(0, Math.min(2, rate));
  }

  setFluidParticleCount(count: number): void {
    const clamped = Math.max(1000, Math.min(1_000_000, Math.trunc(count)));
    if (clamped === this.fluidParticleCount) return;
    this.buildFluidLayer(clamped);
  }

  setTierVisibility(tier1: boolean, tier2: boolean, tier3: boolean): void {
    this.tier1Group.visible = tier1;
    this.tier2Group.visible = tier2;
    this.duneQuad.visible = tier3;
  }

  /** Clears the Tier 3 baked dune target in a single GPU pass. */
  resetRoom(): void {
    if (this.disposed) return;
    const prevTarget = this.renderer.getRenderTarget();
    const prevClearAlpha = this.renderer.getClearAlpha();
    this.renderer.setRenderTarget(this.duneTarget);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.clear(true, true, false);
    this.renderer.setRenderTarget(prevTarget);
    this.renderer.setClearAlpha(prevClearAlpha);
    this.bakedCount = 0;
    this.duneDetail.clear();
    (this.labelView.detail.value as THREE.Vector4).set(0, 0, 0, 0);
  }

  /**
   * Single GPU pass crater carving on the Tier 3 baked dune target.
   * Uses world coordinates (centerX, centerZ) and world radius.
   */
  detonateDuneCrater(centerX: number, centerZ: number, radius: number): void {
    if (this.disposed) return;
    const u = centerX / ARENA_WORLD_W + 0.5;
    const v = 1.0 - (centerZ / ARENA_WORLD_D + 0.5);
    const detailStart = this.duneDetail.count;
    this.duneDetail.addCrater(centerX, centerZ, Math.max(0.02 * ARENA_WORLD_W, radius));
    if (this.duneDetail.active) this.drawDuneDetail(detailStart, false);
    (this.uCraterUv.value as THREE.Vector2).set(u, v);
    this.uCraterRadiusUv.value = Math.max(0.02, radius / ARENA_WORLD_W);

    const prevTarget = this.renderer.getRenderTarget();
    const prevAutoClear = this.renderer.autoClear;
    this.renderer.autoClear = false;
    this.renderer.setRenderTarget(this.duneTarget);
    this.renderer.render(this.duneCarveScene, this.duneCarveCamera);
    this.renderer.setRenderTarget(prevTarget);
    this.renderer.autoClear = prevAutoClear;

    (this.uCraterPos.value as THREE.Vector3).set(centerX, 0, centerZ);
    this.uCraterStrength.value = 38.0;
  }

  /**
   * Recreates the high-res offscreen dune RenderTarget when the canvas resizes.
   */
  resize(width: number, height: number): void {
    if (this.disposed) return;
    const w = Math.max(1, Math.trunc(width));
    const h = Math.max(1, Math.trunc(height));
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);

    const [duneW, duneH] = duneDimensions(w, h);
    if (duneW !== this.duneTarget.width || duneH !== this.duneTarget.height) {
      const oldTarget = this.duneTarget;
      this.duneTarget = this.createDuneTarget(duneW, duneH);
      this.rebuildDuneComposite();
      oldTarget.dispose();
      this.stats.duneTargetWidth = duneW;
      this.stats.duneTargetHeight = duneH;
      this.resetRoom();
    }
  }

  private rebuildDuneComposite(): void {
    this.duneCompositeMat.dispose();
    this.duneCompositeMat = createDuneCompositeMaterial(
      this.duneTarget.texture,
      this.uTime,
      this.labelView,
      this.duneDetail.target?.texture ?? null,
    );
    this.duneQuad.material = this.duneCompositeMat;
  }

  private drawDuneDetail(start: number, rebuild: boolean): void {
    const prevTarget = this.renderer.getRenderTarget();
    const prevAutoClear = this.renderer.autoClear;
    const prevClearAlpha = this.renderer.getClearAlpha();
    const prevClear = this.renderer.getClearColor(this.detailClearColor);
    const r = prevClear.r, g = prevClear.g, b = prevClear.b;
    // Close-up redraws show each face's own number; the base map keeps enlarged results.
    this.labelView.stampCap.value = 0;
    this.duneDetail.draw(this.renderer, start, rebuild);
    this.labelView.stampCap.value = 1;
    this.renderer.setRenderTarget(prevTarget);
    this.renderer.autoClear = prevAutoClear;
    this.renderer.setClearColor(this.detailClearColor.setRGB(r, g, b), prevClearAlpha);
  }

  private groundPoint(ndcX: number, ndcY: number): number {
    this.camera.updateMatrixWorld();
    const p = this.detailRay;
    p.set(ndcX, ndcY, 0.5).unproject(this.camera).sub(this.camera.position);
    if (p.y >= -1e-6) return Infinity;
    return -this.camera.position.y / p.y;
  }

  private updateLabelView(): void {
    this.camera.updateMatrixWorld();
    (this.labelView.right.value as THREE.Vector3).setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
    (this.labelView.up.value as THREE.Vector3).setFromMatrixColumn(this.camera.matrixWorld, 1).normalize();
    const height = Math.max(1, this.renderer.domElement.height);
    const pixels = height / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) * 0.5));
    this.labelView.pixels.value = pixels;

    const detail = this.duneDetail;
    const region = this.labelView.detail.value as THREE.Vector4;
    const t = this.groundPoint(0, 0);
    let wanted = false;
    if (this.duneQuad.visible && detail.count > 0 && Number.isFinite(t) && t > 0) {
      const density = this.duneTarget.width / ARENA_WORLD_W;
      wanted = pixels / t > density * 1.1;
    }
    if (!wanted) {
      if (this.duneQuad.visible || !detail.active) detail.active = false;
      region.set(0, 0, 0, 0);
      // Hiding the dune requires a rebuild later because stamps may arrive while it is hidden.
      if (!this.duneQuad.visible) detail.active = false;
      return;
    }

    const p = this.detailRay;
    const cx0 = this.camera.position.x + p.x * t;
    const cz0 = this.camera.position.z + p.z * t;
    let minX = cx0, maxX = cx0, minZ = cz0, maxZ = cz0;
    const viewDistance = Math.hypot(
      this.camera.position.x - cx0,
      this.camera.position.y,
      this.camera.position.z - cz0,
    );
    // Wide viewports extend well beyond the distance to the center of the view.
    const limit = Math.max(2, t * 1.5, viewDistance * 3);
    for (let k = 0; k < 8; k++) {
      const nx = k === 0 || k === 3 || k === 4 ? -1 : k === 1 || k === 2 || k === 5 ? 1 : 0;
      const ny = k < 2 || k === 6 ? -1 : k < 4 || k === 7 ? 1 : 0;
      let ct = this.groundPoint(nx, ny);
      if (!Number.isFinite(ct)) ct = t * 4;
      let x = this.camera.position.x + p.x * ct;
      let z = this.camera.position.z + p.z * ct;
      x = Math.max(cx0 - limit, Math.min(cx0 + limit, x));
      z = Math.max(cz0 - limit, Math.min(cz0 + limit, z));
      x = Math.max(-ARENA_WORLD_W / 2, Math.min(ARENA_WORLD_W / 2, x));
      z = Math.max(-ARENA_WORLD_D / 2, Math.min(ARENA_WORLD_D / 2, z));
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }

    const width = Math.max(2, Math.max(maxX - minX, (maxZ - minZ) * DUNE_DETAIL_ASPECT) * 1.25);
    if (width >= ARENA_WORLD_W * 0.8) {
      detail.active = false;
      region.set(0, 0, 0, 0);
      return;
    }
    const contains = detail.active
      && minX >= detail.centerX - detail.width * 0.45
      && maxX <= detail.centerX + detail.width * 0.45
      && minZ >= detail.centerZ - detail.depth * 0.45
      && maxZ <= detail.centerZ + detail.depth * 0.45
      && detail.width <= width * 1.65;
    if (!contains) {
      const start = performance.now();
      if (detail.ensureTarget()) this.rebuildDuneComposite();
      detail.centerX = (minX + maxX) * 0.5;
      detail.centerZ = (minZ + maxZ) * 0.5;
      detail.width = width;
      detail.depth = width / DUNE_DETAIL_ASPECT;
      this.drawDuneDetail(0, true);
      this.stats.duneDetailRebuildMs = Number((performance.now() - start).toFixed(3));
      this.stats.duneDetailRebuilds = (this.stats.duneDetailRebuilds ?? 0) + 1;
    }
    region.set(detail.centerX, detail.centerZ, detail.width, detail.depth);
  }

  private stampNewlySettled(frame: DiceHandoffFrame['frame']): void {
    const count = frame.newlySettledCount;
    if (count <= 0) return;
    const stampStart = performance.now();
    const detailStart = this.duneDetail.count;

    const bucketLen = this.stampBuckets.length;
    for (let b = 0; b < bucketLen; b++) {
      this.stampBuckets[b].count = 0;
    }

    const st = frame.settledTransforms;
    const sf = frame.settledFaces;
    for (let i = 0; i < count; i++) {
      const face = sf[i];
      const slot = this.ensureFaceBucket(face);
      const bucket = this.stampBuckets[slot];
      const idx = bucket.count;
      ensureBucketCapacity(bucket, idx + 1);

      const src = i * FLOATS_PER_DIE;
      const dst = idx * 4;
      bucket.currPosScale[dst] = st[src];
      bucket.currPosScale[dst + 1] = st[src + 1];
      bucket.currPosScale[dst + 2] = st[src + 2];
      bucket.currPosScale[dst + 3] = 0.85;

      bucket.currQuat[dst] = st[src + 3];
      bucket.currQuat[dst + 1] = st[src + 4];
      bucket.currQuat[dst + 2] = st[src + 5];
      bucket.currQuat[dst + 3] = st[src + 6];

      bucket.colorPulse[dst] = bucket.colorR;
      bucket.colorPulse[dst + 1] = bucket.colorG;
      bucket.colorPulse[dst + 2] = bucket.colorB;
      bucket.colorPulse[dst + 3] = 0;
      const top = topFaceValue(bucket.faceBucket, bucket.currQuat, dst);
      bucket.labelInfo[idx * 2] = top;
      bucket.labelInfo[idx * 2 + 1] = bucket.faceBucket >= 2 && bucket.faceBucket <= 100
        ? bucket.faceBucket * 4 + (bucket.faceBucket >= 30 ? 2 : 0)
        : 0;
      this.duneDetail.addStamp(st, src, bucket.faceBucket, top);
      bucket.count = idx + 1;
    }

    for (let b = 0; b < this.stampBuckets.length; b++) {
      const sb = this.stampBuckets[b];
      sb.geom.instanceCount = sb.count;
      sb.mesh.visible = sb.count > 0;
      if (sb.count > 0) {
        sb.currPosAttr.needsUpdate = true;
        sb.currQuatAttr.needsUpdate = true;
        sb.colorPulseAttr.needsUpdate = true;
        sb.labelInfoAttr.needsUpdate = true;
      }
    }

    // Incremental GPU stamp into duneTarget with NO clear.
    const prevTarget = this.renderer.getRenderTarget();
    const prevAutoClear = this.renderer.autoClear;
    this.renderer.autoClear = false;
    this.labelView.stampCap.value = 1;
    this.renderer.setRenderTarget(this.duneTarget);
    this.renderer.render(this.duneStampScene, this.duneStampCamera);
    if (this.duneDetail.active) this.drawDuneDetail(detailStart, false);
    this.renderer.setRenderTarget(prevTarget);
    this.renderer.autoClear = prevAutoClear;
    this.stats.duneStampMs = Number((performance.now() - stampStart).toFixed(3));

    this.bakedCount += count;
    // Producer resets newlySettledCount on next step; also zero here so duplicate
    // interpolated render frames between 60 Hz steps never double-stamp.
    frame.newlySettledCount = 0;
  }

  /**
   * Zero-GC hot render loop. Interpolates between frame.prevTransforms and
   * frame.transforms on the GPU using frame.alpha.
   */
  private findMorph(id: number): number {
    for (let i = 0; i < this.morphCount; i++) if (this.morphIds[i] === id) return i;
    return -1;
  }

  private noteReshapes(events: DiceHandoffFrame['eventRings']): void {
    for (let i = 0; i < events.reshapeCount; i++) {
      const id = events.reshapeIds[i];
      let slot = this.findMorph(id);
      if (slot < 0) {
        if (this.morphCount >= this.morphIds.length) continue;
        slot = this.morphCount++;
      }
      this.morphIds[slot] = id;
      this.morphFrom[slot] = events.reshapeFromBucket[i];
      this.morphTo[slot] = events.reshapeToBucket[i];
      this.morphAge[slot] = 0;
    }
    events.reshapeCount = 0;
  }

  private writeMorphAndLabel(
    bucket: InstancedBucket,
    idx: number,
    morphBlend: number,
    glint: number,
    mantissa: number,
    exp10: number,
  ): number {
    const dst2 = idx * 2;
    let bytes = 0;
    const mb = Math.fround(morphBlend);
    const gb = Math.fround(glint);
    if (bucket.morph[dst2] !== mb || bucket.morph[dst2 + 1] !== gb) {
      bucket.morph[dst2] = mb;
      bucket.morph[dst2 + 1] = gb;
      bucket.morphAttr.addUpdateRange(dst2, 2);
      bytes += 8;
    }
    if (!bucket.sphereLabels) {
      const top = topFaceValue(bucket.faceBucket, bucket.currQuat, idx * 4, mantissa, exp10);
      const mode = bucket.faceBucket * 4 + (bucket.faceBucket >= 30 ? 2 : 0);
      if (bucket.labelInfo[dst2] !== top || bucket.labelInfo[dst2 + 1] !== mode) {
        bucket.labelInfo[dst2] = top;
        bucket.labelInfo[dst2 + 1] = mode;
        bucket.labelInfoAttr.addUpdateRange(dst2, 2);
        bytes += 8;
      }
      return bytes;
    }
    const count = encodeBigNumGlyphs(mantissa, exp10, this.glyphScratch, 0);
    const cf = Math.fround(count);
    if (bucket.labelInfo[dst2] !== cf || bucket.labelInfo[dst2 + 1] !== 1) {
      bucket.labelInfo[dst2] = cf;
      bucket.labelInfo[dst2 + 1] = 1;
      bucket.labelInfoAttr.addUpdateRange(dst2, 2);
      bytes += 8;
    }
    for (let g = 0; g < 5; g++) {
      const attr = bucket.glyphAttrs[g];
      const arr = attr.array as Float32Array;
      const base = idx * 4;
      const a = this.glyphScratch[g * 4];
      const b = this.glyphScratch[g * 4 + 1];
      const c = this.glyphScratch[g * 4 + 2];
      const d = this.glyphScratch[g * 4 + 3];
      if (arr[base] !== a || arr[base + 1] !== b || arr[base + 2] !== c || arr[base + 3] !== d) {
        arr[base] = a;
        arr[base + 1] = b;
        arr[base + 2] = c;
        arr[base + 3] = d;
        attr.addUpdateRange(base, 4);
        bytes += 16;
      }
    }
    return bytes;
  }

  private markVisibleSlots(): void {
    this.visibleSlots.fill(0);
    for (let i = 0; i < this.tier1Buckets.length && i < this.visibleSlots.length; i++) {
      if (this.tier1Buckets[i].count > 0 || this.tier2Buckets[i].count > 0) this.visibleSlots[i] = 1;
    }
    this.buckets.setVisibleSlots(this.visibleSlots);
  }

  renderFrame(packet: DiceHandoffFrame, dtSeconds: number): DiceRenderStats {
    if (this.disposed) return this.stats;
    const cpuStart = performance.now();
    const dt = dtSeconds < 0.0005 ? 0.0005 : dtSeconds > 0.05 ? 0.05 : dtSeconds;
    this.elapsed += dt;
    this.uTime.value = this.elapsed;
    this.uAlpha.value = packet.frame.alpha;
    this.uFluidDt.value = dt;
    if (this.fluidFlowRate > 0.001) {
      this.fluidFlowPhase += dt * this.fluidFlowRate;
      this.uFluidFlow.value = this.fluidFlowPhase;
    }
    this.uFluidLevel.value = Math.min(1.0, Math.log10(1 + packet.fluid.mass) / 5.0);
    this.uCraterStrength.value = Math.max(0, (this.uCraterStrength.value as number) * Math.exp(-dt * 4.5));

    const { frame, eventRings: events } = packet;

    // 1. Incremental Tier 3 GPU dune stamp if newlySettledCount > 0.
    if (frame.newlySettledCount > 0) {
      this.stampNewlySettled(frame);
    }

    // 2. Single-pass GPU crater carve events.
    if (events.carveCount > 0) {
      for (let c = 0; c < events.carveCount; c++) {
        this.detonateDuneCrater(events.carveCentersX[c], events.carveCentersZ[c], events.carveRadii[c]);
      }
      events.carveCount = 0;
    }

    this.noteReshapes(events);

    // 3. Seed melting ghosts from merge events (zero-GC SoA pool).
    const meltAdded = events.mergeCount > 0;
    if (events.mergeCount > 0) {
      const mCount = events.mergeCount;
      for (let m = 0; m < mCount && this.meltCount < MAX_MELT; m++) {
        const slot = this.meltCount++;
        const angle = (events.mergeIds[m] * 2.39996) % (Math.PI * 2);
        const rad = 3 + (events.mergeIds[m] % 11);
        this.meltPx[slot] = Math.cos(angle) * rad;
        this.meltPy[slot] = 1.4 + (events.mergeIds[m] % 4) * 0.4;
        this.meltPz[slot] = Math.sin(angle) * rad * 0.8;
        this.meltQx[slot] = 0;
        this.meltQy[slot] = 0;
        this.meltQz[slot] = 0;
        this.meltQw[slot] = 1;
        this.meltBucket[slot] = [4, 6, 8, 10, 12, 20][events.mergeIds[m] % [4, 6, 8, 10, 12, 20].length];
        this.meltAge[slot] = 0;
      }
      events.mergeCount = 0;
    }

    // 4. Read the current tier layout.
    const prevArr = frame.prevTransforms;
    const currArr = frame.transforms;
    const faces = frame.faceBucket;
    const settled = frame.settled;

    const t1Offset = frame.tiers ? frame.tiers.tier1.offset : 0;
    const t1Count = frame.tiers ? frame.tiers.tier1.count : frame.count;
    const t2Offset = frame.tiers ? frame.tiers.tier2.offset : 0;
    const t2Count = frame.tiers ? frame.tiers.tier2.count : 0;

    // Repack Tier 1 and Tier 2 only on a new simulation tick or merge event.
    // The shader interpolates prev/current transforms using frame.alpha between ticks.
    let uploadBytes = 0;
    if (packet.tick !== this.lastPackedTick || meltAdded) {
      const packDt = this.lastPackedTick < 0 ? dt : Math.max(0, this.elapsed - this.lastPackedElapsed);
      this.lastPackedTick = packet.tick;
      this.lastPackedElapsed = this.elapsed;

      this.markVisibleSlots();
      const numBuckets = this.tier1Buckets.length;
      for (let b = 0; b < numBuckets; b++) {
        this.tier1Buckets[b].count = 0;
        this.tier2Buckets[b].count = 0;
      }
      for (let m = 0; m < this.morphCount; ) {
        this.morphAge[m] += packDt;
        if (sampleReshapeMorph(this.morphAge[m]).done) {
          const last = this.morphCount - 1;
          this.morphIds[m] = this.morphIds[last];
          this.morphFrom[m] = this.morphFrom[last];
          this.morphTo[m] = this.morphTo[last];
          this.morphAge[m] = this.morphAge[last];
          this.morphCount = last;
          continue;
        }
        m += 1;
      }

      // Tier 1 hero dice (zero allocations, zero trig).
      const t1End = Math.min(frame.count, t1Offset + t1Count);
      const ids = frame.ids;
      const mant = frame.resultMantissa;
      const expo = frame.resultExp10;
      for (let i = t1Offset; i < t1End; i++) {
        let face = faces[i];
        let morphBlend = 0;
        let glint = 0;
        const morphIndex = this.morphCount > 0 ? this.findMorph(ids[i]) : -1;
        if (morphIndex >= 0) {
          const sample = sampleReshapeMorph(this.morphAge[morphIndex]);
          face = sample.useDestination ? this.morphTo[morphIndex] : this.morphFrom[morphIndex];
          morphBlend = sample.sphereBlend;
          glint = sample.glint;
        }
        const slot = this.ensureFaceBucket(face);
        const bucket = this.tier1Buckets[slot];
        const idx = bucket.count;
        if (idx >= bucket.capacity) ensureBucketCapacity(bucket, idx + 1);

        const src = i * FLOATS_PER_DIE;
        const dst = idx * 4;
        const isSettled = settled[i] === 1;
        const scale = isSettled ? 1.06 : 1.0;

        uploadBytes += writeVec4(bucket.prevPosAttr, bucket.prevPosScale, dst, prevArr[src], prevArr[src + 1], prevArr[src + 2], scale);

        uploadBytes += writeVec4(bucket.currPosAttr, bucket.currPosScale, dst, currArr[src], currArr[src + 1], currArr[src + 2], scale);

        uploadBytes += writeVec4(bucket.prevQuatAttr, bucket.prevQuat, dst, prevArr[src + 3], prevArr[src + 4], prevArr[src + 5], prevArr[src + 6]);

        uploadBytes += writeVec4(bucket.currQuatAttr, bucket.currQuat, dst, currArr[src + 3], currArr[src + 4], currArr[src + 5], currArr[src + 6]);

        uploadBytes += writeVec4(bucket.colorPulseAttr, bucket.colorPulse, dst, bucket.colorR, bucket.colorG, bucket.colorB, isSettled ? 0.55 : 0.0);
        uploadBytes += this.writeMorphAndLabel(bucket, idx, morphBlend, glint, mant[i], expo[i]);
        bucket.count = idx + 1;
      }

      // Step and append melting hero dice in place (swap-remove, zero GC).
      let mIdx = 0;
      while (mIdx < this.meltCount) {
        const age = this.meltAge[mIdx] + packDt;
        if (age >= 0.38) {
          const last = this.meltCount - 1;
          this.meltPx[mIdx] = this.meltPx[last];
          this.meltPy[mIdx] = this.meltPy[last];
          this.meltPz[mIdx] = this.meltPz[last];
          this.meltQx[mIdx] = this.meltQx[last];
          this.meltQy[mIdx] = this.meltQy[last];
          this.meltQz[mIdx] = this.meltQz[last];
          this.meltQw[mIdx] = this.meltQw[last];
          this.meltBucket[mIdx] = this.meltBucket[last];
          this.meltAge[mIdx] = this.meltAge[last];
          this.meltCount = last;
          continue;
        }
        this.meltAge[mIdx] = age;
        const frac = age / 0.38;
        const scale = Math.max(0.05, 1 - frac * 0.92);
        const face = this.meltBucket[mIdx];
        const slot = this.ensureFaceBucket(face);
        const bucket = this.tier1Buckets[slot];
        const idx = bucket.count;
        if (idx >= bucket.capacity) ensureBucketCapacity(bucket, idx + 1);
        const dst = idx * 4;
        const my = this.meltPy[mIdx] * (1 - frac * 0.85) + 0.15;

        uploadBytes += writeVec4(bucket.prevPosAttr, bucket.prevPosScale, dst, this.meltPx[mIdx], my, this.meltPz[mIdx], scale);

        uploadBytes += writeVec4(bucket.currPosAttr, bucket.currPosScale, dst, this.meltPx[mIdx], my, this.meltPz[mIdx], scale);

        uploadBytes += writeVec4(bucket.prevQuatAttr, bucket.prevQuat, dst, this.meltQx[mIdx], this.meltQy[mIdx], this.meltQz[mIdx], this.meltQw[mIdx]);

        uploadBytes += writeVec4(bucket.currQuatAttr, bucket.currQuat, dst, this.meltQx[mIdx], this.meltQy[mIdx], this.meltQz[mIdx], this.meltQw[mIdx]);

        uploadBytes += writeVec4(bucket.colorPulseAttr, bucket.colorPulse, dst, 1.0, 0.85, 0.4, 1.0);
        uploadBytes += this.writeMorphAndLabel(bucket, idx, 0, 0, 1, 0);
        bucket.count = idx + 1;
        mIdx += 1;
      }

      this.requestHeroModels();

      // Upload Tier 2 granular avalanche dice (up to 150k, zero GC).
      const t2End = Math.min(frame.count, t2Offset + t2Count);
      for (let i = t2Offset; i < t2End; i++) {
        const face = faces[i];
        const slot = this.ensureFaceBucket(face);
        const bucket = this.tier2Buckets[slot];
        const idx = bucket.count;
        if (idx >= bucket.capacity) ensureBucketCapacity(bucket, idx + 1);

        const src = i * FLOATS_PER_DIE;
        const dst = idx * 4;

        uploadBytes += writeVec4(bucket.prevPosAttr, bucket.prevPosScale, dst, prevArr[src], prevArr[src + 1], prevArr[src + 2], 0.72);

        uploadBytes += writeVec4(bucket.currPosAttr, bucket.currPosScale, dst, currArr[src], currArr[src + 1], currArr[src + 2], 0.72);

        uploadBytes += writeVec4(bucket.prevQuatAttr, bucket.prevQuat, dst, prevArr[src + 3], prevArr[src + 4], prevArr[src + 5], prevArr[src + 6]);

        uploadBytes += writeVec4(bucket.currQuatAttr, bucket.currQuat, dst, currArr[src + 3], currArr[src + 4], currArr[src + 5], currArr[src + 6]);

        uploadBytes += writeVec4(bucket.colorPulseAttr, bucket.colorPulse, dst, bucket.colorR * 0.92, bucket.colorG * 0.92, bucket.colorB * 0.92, 0.0);
        uploadBytes += this.writeMorphAndLabel(bucket, idx, 0, 0, mant[i], expo[i]);
        bucket.count = idx + 1;
      }

      const totalBuckets = this.tier1Buckets.length;
      for (let b = 0; b < totalBuckets; b++) {
        commitBucket(this.tier1Buckets[b]);
        commitBucket(this.tier2Buckets[b]);
      }
    }

    this.stats.uploadBytes = uploadBytes;
    const uploadDone = performance.now();

    if (!this.cameraLocked) {
      const orbit = Math.sin(this.elapsed * 0.22) * 0.24;
      this.camera.position.set(Math.sin(orbit) * 30, 24, Math.cos(orbit) * 30);
      this.camera.lookAt(0, 1.5, 0);
    }

    if (this.fluidEnabled && this.backend === 'webgpu' && this.fluidComputeNode) {
      this.renderer.compute(this.fluidComputeNode as Parameters<THREE.WebGPURenderer['compute']>[0]);
    }

    this.updateLabelView();
    this.renderer.render(this.scene, this.camera);
    for (let b = 0; b < this.tier1Buckets.length; b++) {
      if (this.tier1Group.visible) clearRenderedBucket(this.tier1Buckets[b]);
      if (this.tier2Group.visible) clearRenderedBucket(this.tier2Buckets[b]);
    }
    const submitDone = performance.now();

    const info = this.renderer.info.render as { drawCalls: number; calls: number; triangles: number; timestamp?: number };
    const gpuTimestamp = typeof info.timestamp === 'number' && info.timestamp > 0 ? info.timestamp : null;

    this.stats.backend = this.backend;
    this.stats.gpuInfo = this.gpuInfo;
    this.stats.drawCalls = info.drawCalls;
    this.stats.triangles = info.triangles;
    this.stats.tier1Count = t1Count;
    this.stats.tier2Count = t2Count;
    this.stats.bakedCount = this.bakedCount;
    this.stats.fluidParticles = this.fluidEnabled ? this.fluidParticleCount : 0;
    this.stats.fluidEnabled = this.fluidEnabled;
    this.stats.meltingCount = this.meltCount;
    this.stats.livePolyBuckets = this.buckets.livePolyBuckets;
    let sphereDice = 0;
    for (let b = 0; b < this.tier1Buckets.length; b++) {
      if (this.tier1Buckets[b].sphereLabels) sphereDice += this.tier1Buckets[b].count + this.tier2Buckets[b].count;
    }
    this.stats.sphereDice = sphereDice;
    this.stats.morphingDice = this.morphCount;
    this.stats.uploadMs = Number((uploadDone - cpuStart).toFixed(3));
    this.stats.submitMs = Number((submitDone - uploadDone).toFixed(3));
    this.stats.totalCpuMs = Number((submitDone - cpuStart).toFixed(3));
    this.stats.gpuMs = gpuTimestamp !== null ? Number(gpuTimestamp.toFixed(3)) : null;

    return this.stats;
  }

  setCamera(px: number, py: number, pz: number, tx: number, ty: number, tz: number): void {
    this.cameraLocked = true;
    this.camera.position.set(px, py, pz);
    this.camera.lookAt(tx, ty, tz);
  }

  clearCameraLock(): void {
    this.cameraLocked = false;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let i = 0; i < this.tier1Buckets.length; i++) {
      this.tier1Buckets[i].geom.dispose();
      this.tier2Buckets[i].geom.dispose();
      this.stampBuckets[i].geom.dispose();
    }
    this.atlas.dispose();
    this.dieMat.dispose();
    for (const material of this.heroMaterials) material?.dispose();
    this.stampMat.dispose();
    this.duneTarget.dispose();
    this.duneDetail.dispose();
    this.duneCompositeMat.dispose();
    this.duneQuad.geometry.dispose();
    if (this.fluidMesh) {
      this.fluidMesh.geometry.dispose();
      (this.fluidMesh.material as THREE.Material).dispose();
    }
    this.renderer.dispose();
  }
}

