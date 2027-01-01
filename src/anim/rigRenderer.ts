/**
 * Single-draw-call-per-atlas 2D skeletal rig renderer for Three.js WebGPURenderer
 * (with automatic WebGL2 fallback).
 *
 * Each character's visible slots are packed into a single InstancedBufferGeometry
 * of unit quads with per-instance 2D affine transforms, UV rects, image pivots,
 * and z-order. One draw call renders an entire character (or up to maxInstances
 * parts across many characters sharing the same atlas).
 *
 * Zero-GC per-frame update path.
 */
import * as THREE from 'three/webgpu';
import {
  attribute,
  positionLocal,
  texture,
  uv,
  vec2,
  vec3,
} from 'three/tsl';
import type { SpriteAtlas, SpriteAtlasFrame } from '../assets/schemas.ts';
import {
  FLOATS_PER_SOCKET,
  FLOATS_PER_WORLD_BONE,
  evaluateMeshVertices,
  type CompiledRig,
  type RigPoseState,
} from './solver.ts';

export type RigBackendKind = 'webgpu' | 'webgl2';

export interface RigRenderStats {
  backend: RigBackendKind;
  drawCalls: number;
  partCount: number;
  characterCount: number;
}

export interface CharacterRenderEntry {
  rig: CompiledRig;
  pose: RigPoseState;
  /** World root offset in scene units. */
  x: number;
  y: number;
  z: number;
  scale: number;
  flipX: boolean;
}

interface ResolvedAtlasFrame {
  u0: number;
  v0: number;
  uSize: number;
  vSize: number;
  w: number;
  h: number;
  defaultPivotX: number;
  defaultPivotY: number;
}

/**
 * Resolve partTag -> atlas frame metrics once on atlas load.
 * Atlas textures are uploaded with flipY = false so top-left pixel (x, y) maps
 * directly to UV (x / width, y / height).
 */
function buildPartLookup(atlas: SpriteAtlas): Map<string, ResolvedAtlasFrame> {
  const map = new Map<string, ResolvedAtlasFrame>();
  const invW = 1 / atlas.width;
  const invH = 1 / atlas.height;
  for (const [frameName, frame] of Object.entries<SpriteAtlasFrame>(atlas.frames)) {
    const entry: ResolvedAtlasFrame = {
      u0: frame.x * invW,
      v0: frame.y * invH,
      uSize: frame.w * invW,
      vSize: frame.h * invH,
      w: frame.w,
      h: frame.h,
      defaultPivotX: frame.pivotX * frame.w,
      defaultPivotY: frame.pivotY * frame.h,
    };
    if (frame.part) map.set(frame.part, entry);
    if (!map.has(frameName)) map.set(frameName, entry);
  }
  return map;
}

function createRigBatchMaterial(atlasTex: THREE.Texture): THREE.MeshBasicNodeMaterial {
  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    alphaTest: 0.01,
    premultipliedAlpha: true,
  });

  const aMat0 = attribute('aMat0', 'vec4'); // [a, b, c, d]
  const aPosZ = attribute('aPosZ', 'vec4'); // [tx, ty, z, alpha]
  const aUvRect = attribute('aUvRect', 'vec4'); // [u0, v0, uSize, vSize]
  const aPivotSize = attribute('aPivotSize', 'vec4'); // [pivotX, pivotY, w, h]

  // Unit quad positionLocal.xy is in [0, 1] x [0, 1] (x: left->right, y: top->bottom).
  // Convert y-down image pixels into y-up rig space around (pivotX, pivotY).
  const localX = positionLocal.x.mul(aPivotSize.z).sub(aPivotSize.x);
  const localY = aPivotSize.y.sub(positionLocal.y.mul(aPivotSize.w));

  const worldX = aMat0.x.mul(localX).add(aMat0.z.mul(localY)).add(aPosZ.x);
  const worldY = aMat0.y.mul(localX).add(aMat0.w.mul(localY)).add(aPosZ.y);

  mat.positionNode = vec3(worldX, worldY, aPosZ.z);

  const sampleUv = vec2(
    aUvRect.x.add(uv().x.mul(aUvRect.z)),
    aUvRect.y.add(uv().y.mul(aUvRect.w)),
  );
  const texel = texture(atlasTex, sampleUv);
  mat.colorNode = texel.rgb;
  mat.opacityNode = texel.a.mul(aPosZ.w);

  return mat;
}

function createSkinnedMeshMaterial(
  atlasTex: THREE.Texture,
  additive: boolean,
): THREE.MeshBasicNodeMaterial {
  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    alphaTest: additive ? 0 : 0.01,
    premultipliedAlpha: !additive,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  });
  const texel = texture(atlasTex, uv());
  mat.colorNode = texel.rgb;
  mat.opacityNode = texel.a;
  return mat;
}

const MAX_SKINNED_VERTICES = 8192;
const MAX_SKINNED_INDICES = 16384;

/**
 * Single-draw-call batched rig mesh for one SpriteAtlas.
 * Rigid-only characters pack into one InstancedBufferGeometry; mesh-skinned characters
 * pack all rigid + LBS-skinned slots in exact painter's order into one dynamic BufferGeometry
 * child mesh (`skinnedMesh`), and additive VFX slots pack into `additiveMesh`.
 */
export class RigAtlasBatch {
  readonly mesh: THREE.Mesh;
  readonly skinnedMesh: THREE.Mesh;
  readonly additiveMesh: THREE.Mesh;
  readonly maxInstances: number;

  private readonly geom: THREE.InstancedBufferGeometry;
  private readonly mat: THREE.MeshBasicNodeMaterial;
  private readonly atlasTex: THREE.Texture;
  private readonly partLookup: Map<string, ResolvedAtlasFrame>;

  private readonly mat0Buf: Float32Array;
  private readonly posZBuf: Float32Array;
  private readonly uvRectBuf: Float32Array;
  private readonly pivotSizeBuf: Float32Array;

  private readonly mat0Attr: THREE.InstancedBufferAttribute;
  private readonly posZAttr: THREE.InstancedBufferAttribute;
  private readonly uvRectAttr: THREE.InstancedBufferAttribute;
  private readonly pivotSizeAttr: THREE.InstancedBufferAttribute;

  // Dynamic triangle buffers for LBS weighted meshes + unified painter's-order rendering
  private readonly skinGeom: THREE.BufferGeometry;
  private readonly skinMat: THREE.MeshBasicNodeMaterial;
  private readonly skinPosBuf: Float32Array;
  private readonly skinUvBuf: Float32Array;
  private readonly skinIdxBuf: Uint16Array;
  private readonly skinPosAttr: THREE.BufferAttribute;
  private readonly skinUvAttr: THREE.BufferAttribute;
  private readonly skinIdxAttr: THREE.BufferAttribute;
  private skinVertCount = 0;
  private skinIdxCount = 0;

  // Dynamic triangle buffers for additive VFX slots
  private readonly addGeom: THREE.BufferGeometry;
  private readonly addMat: THREE.MeshBasicNodeMaterial;
  private readonly addPosBuf: Float32Array;
  private readonly addUvBuf: Float32Array;
  private readonly addIdxBuf: Uint16Array;
  private readonly addPosAttr: THREE.BufferAttribute;
  private readonly addUvAttr: THREE.BufferAttribute;
  private readonly addIdxAttr: THREE.BufferAttribute;
  private addVertCount = 0;
  private addIdxCount = 0;

  private meshScratch = new Float32Array(256);
  private instanceCount = 0;
  private pushedPartCount = 0;

  constructor(atlas: SpriteAtlas, image: TexImageSource, maxInstances = 2048) {
    this.maxInstances = maxInstances;
    this.partLookup = buildPartLookup(atlas);

    const tex = new THREE.Texture(image);
    tex.flipY = false;
    tex.premultiplyAlpha = true;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    this.atlasTex = tex;

    // Unit quad: x in [0, 1] (left->right), y in [0, 1] (top->bottom).
    const geom = new THREE.InstancedBufferGeometry();
    const positions = new Float32Array([
      0, 0, 0,
      1, 0, 0,
      1, 1, 0,
      0, 1, 0,
    ]);
    const uvs = new Float32Array([
      0, 0,
      1, 0,
      1, 1,
      0, 1,
    ]);
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geom.setIndex([0, 2, 1, 0, 3, 2]);

    this.mat0Buf = new Float32Array(maxInstances * 4);
    this.posZBuf = new Float32Array(maxInstances * 4);
    this.uvRectBuf = new Float32Array(maxInstances * 4);
    this.pivotSizeBuf = new Float32Array(maxInstances * 4);

    this.mat0Attr = new THREE.InstancedBufferAttribute(this.mat0Buf, 4);
    this.posZAttr = new THREE.InstancedBufferAttribute(this.posZBuf, 4);
    this.uvRectAttr = new THREE.InstancedBufferAttribute(this.uvRectBuf, 4);
    this.pivotSizeAttr = new THREE.InstancedBufferAttribute(this.pivotSizeBuf, 4);

    this.mat0Attr.setUsage(THREE.DynamicDrawUsage);
    this.posZAttr.setUsage(THREE.DynamicDrawUsage);
    this.uvRectAttr.setUsage(THREE.DynamicDrawUsage);
    this.pivotSizeAttr.setUsage(THREE.DynamicDrawUsage);

    geom.setAttribute('aMat0', this.mat0Attr);
    geom.setAttribute('aPosZ', this.posZAttr);
    geom.setAttribute('aUvRect', this.uvRectAttr);
    geom.setAttribute('aPivotSize', this.pivotSizeAttr);
    geom.instanceCount = 0;

    this.geom = geom;
    this.mat = createRigBatchMaterial(tex);
    this.mesh = new THREE.Mesh(geom, this.mat);
    this.mesh.frustumCulled = false;

    // Unified dynamic triangle stream for mesh-skinned rigs (normal blend, exact painter's order).
    this.skinPosBuf = new Float32Array(MAX_SKINNED_VERTICES * 3);
    this.skinUvBuf = new Float32Array(MAX_SKINNED_VERTICES * 2);
    this.skinIdxBuf = new Uint16Array(MAX_SKINNED_INDICES);
    this.skinPosAttr = new THREE.BufferAttribute(this.skinPosBuf, 3);
    this.skinUvAttr = new THREE.BufferAttribute(this.skinUvBuf, 2);
    this.skinIdxAttr = new THREE.BufferAttribute(this.skinIdxBuf, 1);
    this.skinPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.skinUvAttr.setUsage(THREE.DynamicDrawUsage);
    this.skinIdxAttr.setUsage(THREE.DynamicDrawUsage);
    this.skinGeom = new THREE.BufferGeometry();
    this.skinGeom.setAttribute('position', this.skinPosAttr);
    this.skinGeom.setAttribute('uv', this.skinUvAttr);
    this.skinGeom.setIndex(this.skinIdxAttr);
    this.skinGeom.setDrawRange(0, 0);
    this.skinMat = createSkinnedMeshMaterial(tex, false);
    this.skinnedMesh = new THREE.Mesh(this.skinGeom, this.skinMat);
    this.skinnedMesh.frustumCulled = false;
    this.skinnedMesh.renderOrder = 1;
    this.mesh.add(this.skinnedMesh);

    // Additive VFX dynamic triangle stream (slashes, sparks, magic glows).
    this.addPosBuf = new Float32Array(MAX_SKINNED_VERTICES * 3);
    this.addUvBuf = new Float32Array(MAX_SKINNED_VERTICES * 2);
    this.addIdxBuf = new Uint16Array(MAX_SKINNED_INDICES);
    this.addPosAttr = new THREE.BufferAttribute(this.addPosBuf, 3);
    this.addUvAttr = new THREE.BufferAttribute(this.addUvBuf, 2);
    this.addIdxAttr = new THREE.BufferAttribute(this.addIdxBuf, 1);
    this.addPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.addUvAttr.setUsage(THREE.DynamicDrawUsage);
    this.addIdxAttr.setUsage(THREE.DynamicDrawUsage);
    this.addGeom = new THREE.BufferGeometry();
    this.addGeom.setAttribute('position', this.addPosAttr);
    this.addGeom.setAttribute('uv', this.addUvAttr);
    this.addGeom.setIndex(this.addIdxAttr);
    this.addGeom.setDrawRange(0, 0);
    this.addMat = createSkinnedMeshMaterial(tex, true);
    this.additiveMesh = new THREE.Mesh(this.addGeom, this.addMat);
    this.additiveMesh.frustumCulled = false;
    this.additiveMesh.renderOrder = 2;
    this.mesh.add(this.additiveMesh);
  }

  beginFrame(): void {
    this.instanceCount = 0;
    this.skinVertCount = 0;
    this.skinIdxCount = 0;
    this.addVertCount = 0;
    this.addIdxCount = 0;
    this.pushedPartCount = 0;
  }

  private pushQuadTriangles(
    additive: boolean,
    ma: number,
    mb: number,
    mc: number,
    md: number,
    tx: number,
    ty: number,
    z: number,
    pivotX: number,
    pivotY: number,
    frame: ResolvedAtlasFrame,
  ): void {
    const posBuf = additive ? this.addPosBuf : this.skinPosBuf;
    const uvBuf = additive ? this.addUvBuf : this.skinUvBuf;
    const idxBuf = additive ? this.addIdxBuf : this.skinIdxBuf;
    const baseV = additive ? this.addVertCount : this.skinVertCount;
    const baseI = additive ? this.addIdxCount : this.skinIdxCount;
    if (baseV + 4 > MAX_SKINNED_VERTICES || baseI + 6 > MAX_SKINNED_INDICES) return;

    const xL = -pivotX;
    const xR = frame.w - pivotX;
    const yT = pivotY;
    const yB = pivotY - frame.h;

    const cx = [xL, xR, xR, xL];
    const cy = [yT, yT, yB, yB];
    const cu = [frame.u0, frame.u0 + frame.uSize, frame.u0 + frame.uSize, frame.u0];
    const cv = [frame.v0, frame.v0, frame.v0 + frame.vSize, frame.v0 + frame.vSize];

    for (let k = 0; k < 4; k++) {
      const vi = (baseV + k) * 3;
      posBuf[vi] = ma * cx[k] + mc * cy[k] + tx;
      posBuf[vi + 1] = mb * cx[k] + md * cy[k] + ty;
      posBuf[vi + 2] = z;
      const ui = (baseV + k) * 2;
      uvBuf[ui] = cu[k];
      uvBuf[ui + 1] = cv[k];
    }
    idxBuf[baseI] = baseV;
    idxBuf[baseI + 1] = baseV + 2;
    idxBuf[baseI + 2] = baseV + 1;
    idxBuf[baseI + 3] = baseV;
    idxBuf[baseI + 4] = baseV + 3;
    idxBuf[baseI + 5] = baseV + 2;

    if (additive) {
      this.addVertCount = baseV + 4;
      this.addIdxCount = baseI + 6;
    } else {
      this.skinVertCount = baseV + 4;
      this.skinIdxCount = baseI + 6;
    }
  }

  /**
   * Append all visible slots of a solved character into the GPU buffers (zero-GC).
   */
  pushCharacter(entry: CharacterRenderEntry): void {
    const { rig, pose, x: rootX, y: rootY, z: rootZ, scale, flipX } = entry;
    const unitScale = scale / rig.pixelsPerUnit;
    const signX = flipX ? -1 : 1;
    const W = pose.worldTransforms;
    const SW = pose.socketWorld;
    const useTriangleStream = rig.hasMeshes;

    if (rig.maxMeshVertices * 2 > this.meshScratch.length) {
      this.meshScratch = new Float32Array(rig.maxMeshVertices * 2);
    }

    for (let orderPos = 0; orderPos < rig.slotCount; orderPos++) {
      const slotIdx = pose.drawOrder[orderPos];
      const attIdx = pose.slotAttachments[slotIdx];
      if (attIdx < 0) continue;

      const att = rig.attachments[attIdx];
      const frame = this.partLookup.get(att.part);
      if (!frame) continue;

      const isAdditive = rig.slotBlendMode[slotIdx] === 1;
      const z = rootZ + orderPos * 0.002;

      if (att.mesh) {
        const mesh = att.mesh;
        evaluateMeshVertices(mesh, pose, this.meshScratch);
        const posBuf = isAdditive ? this.addPosBuf : this.skinPosBuf;
        const uvBuf = isAdditive ? this.addUvBuf : this.skinUvBuf;
        const idxBuf = isAdditive ? this.addIdxBuf : this.skinIdxBuf;
        const baseV = isAdditive ? this.addVertCount : this.skinVertCount;
        const baseI = isAdditive ? this.addIdxCount : this.skinIdxCount;
        const vCount = mesh.vertexCount;
        const tLen = mesh.triangles.length;
        if (baseV + vCount > MAX_SKINNED_VERTICES || baseI + tLen > MAX_SKINNED_INDICES) continue;

        for (let v = 0; v < vCount; v++) {
          const vi = (baseV + v) * 3;
          posBuf[vi] = rootX + this.meshScratch[v * 2] * unitScale * signX;
          posBuf[vi + 1] = rootY + this.meshScratch[v * 2 + 1] * unitScale;
          posBuf[vi + 2] = z;
          const ui = (baseV + v) * 2;
          uvBuf[ui] = frame.u0 + mesh.uvs[v * 2] * frame.uSize;
          uvBuf[ui + 1] = frame.v0 + mesh.uvs[v * 2 + 1] * frame.vSize;
        }
        for (let ti = 0; ti < tLen; ti++) {
          idxBuf[baseI + ti] = baseV + mesh.triangles[ti];
        }
        if (isAdditive) {
          this.addVertCount = baseV + vCount;
          this.addIdxCount = baseI + tLen;
        } else {
          this.skinVertCount = baseV + vCount;
          this.skinIdxCount = baseI + tLen;
        }
        this.pushedPartCount++;
        continue;
      }

      // Check if this slot is driven by a socket with an active world-space override (e.g. Pip on floor during pickup).
      let worldOverrideSocket = -1;
      for (let s = 0; s < rig.socketCount; s++) {
        if (rig.socketDrivenSlot[s] === slotIdx && SW[s * FLOATS_PER_SOCKET + 3] === 1) {
          worldOverrideSocket = s;
          break;
        }
      }

      let ma: number;
      let mb: number;
      let mc: number;
      let md: number;
      let tx: number;
      let ty: number;

      if (worldOverrideSocket >= 0) {
        const sOff = worldOverrideSocket * FLOATS_PER_SOCKET;
        const sx = SW[sOff];
        const sy = SW[sOff + 1];
        const sr = SW[sOff + 2];
        const cosR = Math.cos(sr);
        const sinR = Math.sin(sr);
        ma = cosR * att.scaleX * unitScale * signX;
        mb = sinR * att.scaleX * unitScale;
        mc = -sinR * att.scaleY * unitScale * signX;
        md = cosR * att.scaleY * unitScale;
        tx = rootX + sx * unitScale * signX;
        ty = rootY + sy * unitScale;
      } else {
        const bIdx = rig.slotBoneIndex[slotIdx];
        const bOff = bIdx * FLOATS_PER_WORLD_BONE;
        const ba = W[bOff];
        const bb = W[bOff + 1];
        const bc = W[bOff + 2];
        const bd = W[bOff + 3];
        const btx = W[bOff + 4];
        const bty = W[bOff + 5];

        const cosR = Math.cos(att.rotRad);
        const sinR = Math.sin(att.rotRad);
        const la = cosR * att.scaleX;
        const lb = sinR * att.scaleX;
        const lc = -sinR * att.scaleY;
        const ld = cosR * att.scaleY;

        const ca = ba * la + bc * lb;
        const cb = bb * la + bd * lb;
        const cc = ba * lc + bc * ld;
        const cd = bb * lc + bd * ld;
        const ctx = ba * att.x + bc * att.y + btx;
        const cty = bb * att.x + bd * att.y + bty;

        ma = ca * unitScale * signX;
        mb = cb * unitScale;
        mc = cc * unitScale * signX;
        md = cd * unitScale;
        tx = rootX + ctx * unitScale * signX;
        ty = rootY + cty * unitScale;
      }

      const pivotX = att.pivotX !== undefined ? att.pivotX : frame.defaultPivotX;
      const pivotY = att.pivotY !== undefined ? att.pivotY : frame.defaultPivotY;

      if (useTriangleStream || isAdditive) {
        this.pushQuadTriangles(isAdditive, ma, mb, mc, md, tx, ty, z, pivotX, pivotY, frame);
        this.pushedPartCount++;
        continue;
      }

      if (this.instanceCount >= this.maxInstances) break;
      const idx4 = this.instanceCount * 4;
      this.mat0Buf[idx4] = ma;
      this.mat0Buf[idx4 + 1] = mb;
      this.mat0Buf[idx4 + 2] = mc;
      this.mat0Buf[idx4 + 3] = md;

      // Small z increment per slot ensures exact back-to-front draw order.
      this.posZBuf[idx4] = tx;
      this.posZBuf[idx4 + 1] = ty;
      this.posZBuf[idx4 + 2] = z;
      this.posZBuf[idx4 + 3] = 1;

      this.uvRectBuf[idx4] = frame.u0;
      this.uvRectBuf[idx4 + 1] = frame.v0;
      this.uvRectBuf[idx4 + 2] = frame.uSize;
      this.uvRectBuf[idx4 + 3] = frame.vSize;

      this.pivotSizeBuf[idx4] = pivotX;
      this.pivotSizeBuf[idx4 + 1] = pivotY;
      this.pivotSizeBuf[idx4 + 2] = frame.w;
      this.pivotSizeBuf[idx4 + 3] = frame.h;

      this.instanceCount++;
      this.pushedPartCount++;
    }
  }

  commitFrame(): number {
    this.geom.instanceCount = this.instanceCount;
    this.mat0Attr.needsUpdate = true;
    this.posZAttr.needsUpdate = true;
    this.uvRectAttr.needsUpdate = true;
    this.pivotSizeAttr.needsUpdate = true;

    this.skinGeom.setDrawRange(0, this.skinIdxCount);
    this.skinnedMesh.visible = this.skinIdxCount > 0;
    if (this.skinIdxCount > 0) {
      this.skinPosAttr.needsUpdate = true;
      this.skinUvAttr.needsUpdate = true;
      this.skinIdxAttr.needsUpdate = true;
    }

    this.addGeom.setDrawRange(0, this.addIdxCount);
    this.additiveMesh.visible = this.addIdxCount > 0;
    if (this.addIdxCount > 0) {
      this.addPosAttr.needsUpdate = true;
      this.addUvAttr.needsUpdate = true;
      this.addIdxAttr.needsUpdate = true;
    }

    return this.pushedPartCount;
  }

  get activePartCount(): number {
    return this.pushedPartCount;
  }

  dispose(): void {
    this.geom.dispose();
    this.mat.dispose();
    this.skinGeom.dispose();
    this.skinMat.dispose();
    this.addGeom.dispose();
    this.addMat.dispose();
    this.atlasTex.dispose();
  }
}

export interface RigStandaloneRendererOptions {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  preferredBackend?: 'auto' | 'webgpu' | 'webgl2';
}

/**
 * Standalone Three.js WebGPURenderer (with automatic WebGL2 fallback) hosting
 * RigAtlasBatch instances for the ?spike=rig scene and preview harness.
 */
export class RigStageRenderer {
  private readonly renderer: THREE.WebGPURenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.OrthographicCamera;
  private backend: RigBackendKind = 'webgl2';
  private disposed = false;

  private readonly stats: RigRenderStats = {
    backend: 'webgl2',
    drawCalls: 0,
    partCount: 0,
    characterCount: 0,
  };

  private constructor(
    renderer: THREE.WebGPURenderer,
    backend: RigBackendKind,
    width: number,
    height: number,
  ) {
    this.renderer = renderer;
    this.backend = backend;
    this.stats.backend = backend;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#16141d');

    const halfW = width * 0.5;
    const halfH = height * 0.5;
    this.camera = new THREE.OrthographicCamera(-halfW, halfW, halfH, -halfH, -100, 100);
    this.camera.position.set(0, 0, 10);
    this.camera.lookAt(0, 0, 0);

    // Subtle ground reference line so foot contact and walk stride read clearly.
    const floorGeom = new THREE.PlaneGeometry(width * 0.85, 3);
    const floorMat = new THREE.MeshBasicNodeMaterial({ color: new THREE.Color('#3b334c') });
    const floorMesh = new THREE.Mesh(floorGeom, floorMat);
    floorMesh.position.set(0, -210, -1);
    this.scene.add(floorMesh);
  }

  static async create(options: RigStandaloneRendererOptions): Promise<RigStageRenderer> {
    const forceWebGL = options.preferredBackend === 'webgl2';
    const renderer = new THREE.WebGPURenderer({
      canvas: options.canvas,
      antialias: true,
      alpha: false,
      forceWebGL,
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(options.width, options.height, false);
    await renderer.init();

    const isWebGPU =
      !forceWebGL &&
      Boolean((renderer.backend as { isWebGPUBackend?: boolean } | undefined)?.isWebGPUBackend);
    const backend: RigBackendKind = isWebGPU ? 'webgpu' : 'webgl2';
    return new RigStageRenderer(renderer, backend, options.width, options.height);
  }

  getBackend(): RigBackendKind {
    return this.backend;
  }

  resize(width: number, height: number): void {
    if (this.disposed) return;
    this.renderer.setSize(width, height, false);
    const halfW = width * 0.5;
    const halfH = height * 0.5;
    this.camera.left = -halfW;
    this.camera.right = halfW;
    this.camera.top = halfH;
    this.camera.bottom = -halfH;
    this.camera.updateProjectionMatrix();
  }

  render(batches: ReadonlyArray<RigAtlasBatch>, characterCount: number): RigRenderStats {
    if (this.disposed) return this.stats;
    let totalParts = 0;
    let activeBatches = 0;
    for (let i = 0; i < batches.length; i++) {
      const count = batches[i].commitFrame();
      totalParts += count;
      if (count > 0) activeBatches++;
    }
    this.renderer.render(this.scene, this.camera);
    this.stats.drawCalls = activeBatches;
    this.stats.partCount = totalParts;
    this.stats.characterCount = characterCount;
    return this.stats;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.renderer.dispose();
  }
}
