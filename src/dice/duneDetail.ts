import * as THREE from 'three/webgpu';
import { colorForFaceBucket, createGeometryForBucket } from './diceAtlas.ts';

export const DUNE_EVENT_STRIDE = 9;
const DETAIL_W = 2048;
const DETAIL_H = 1152;
export const DUNE_DETAIL_ASPECT = DETAIL_W / DETAIL_H;
const STRIDE = DUNE_EVENT_STRIDE;

interface DetailBucket {
  face: number;
  mesh: THREE.Mesh;
  geometry: THREE.InstancedBufferGeometry;
  pos: THREE.InstancedBufferAttribute;
  quat: THREE.InstancedBufferAttribute;
  color: THREE.InstancedBufferAttribute;
  label: THREE.InstancedBufferAttribute;
  capacity: number;
  count: number;
}

/** Keeps the order of stamps and craters so a close-up region can be redrawn at screen resolution. */
export class DuneDetail {
  data = new Float32Array(STRIDE * 1024);
  count = 0;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 60);
  private readonly buckets = new Map<number, DetailBucket>();
  private readonly craterUv = new THREE.Vector4();
  private readonly craterScene = new THREE.Scene();
  private readonly craterCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  private readonly craterMesh: THREE.Mesh;
  target: THREE.RenderTarget | null = null;
  active = false;
  centerX = 0;
  centerZ = 0;
  width = 1;
  depth = 1;

  constructor(
    private readonly stampMaterial: THREE.Material,
    private readonly makeCraterMaterial: (region: THREE.Vector4, crater: THREE.Vector4) => {
      material: THREE.Material;
    },
  ) {
    this.camera.position.set(0, 30, 0);
    this.camera.lookAt(0, 0, 0);
    this.craterCamera.position.set(0, 0, 2);
    const material = this.makeCraterMaterial(this.region, this.craterUv).material;
    this.craterMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    this.craterMesh.frustumCulled = false;
    this.craterScene.add(this.craterMesh);
  }

  readonly region = new THREE.Vector4(0, 0, 1, 1);

  private append(): number {
    if ((this.count + 1) * STRIDE > this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    return this.count++ * STRIDE;
  }

  addStamp(transforms: Float32Array, src: number, face: number, top: number): void {
    const dst = this.append();
    for (let k = 0; k < 7; k++) this.data[dst + k] = transforms[src + k];
    this.data[dst + 7] = face;
    this.data[dst + 8] = top;
  }

  addCrater(x: number, z: number, radius: number): void {
    const dst = this.append();
    this.data[dst] = x;
    this.data[dst + 1] = z;
    this.data[dst + 2] = radius;
    this.data[dst + 8] = -1;
  }

  clear(): void {
    this.count = 0;
    this.active = false;
  }

  ensureTarget(): boolean {
    if (this.target) return false;
    this.target = new THREE.RenderTarget(DETAIL_W, DETAIL_H, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
    });
    return true;
  }

  private bucket(face: number): DetailBucket {
    const existing = this.buckets.get(face);
    if (existing) return existing;
    const base = createGeometryForBucket(face, 0.52);
    const geometry = new THREE.InstancedBufferGeometry();
    for (const name of ['position', 'normal', 'uv', 'aSpherePos']) {
      geometry.setAttribute(name, base.getAttribute(name).clone());
    }
    base.dispose();
    const capacity = 64;
    const pos = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    const quat = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    const color = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    const label = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2), 2);
    geometry.setAttribute('aCurrPosScale', pos);
    geometry.setAttribute('aCurrQuat', quat);
    geometry.setAttribute('aInstColorPulse', color);
    geometry.setAttribute('aLabelInfo', label);
    geometry.instanceCount = 0;
    const mesh = new THREE.Mesh(geometry, this.stampMaterial);
    mesh.frustumCulled = false;
    mesh.visible = false;
    this.scene.add(mesh);
    const bucket = { face, mesh, geometry, pos, quat, color, label, capacity, count: 0 };
    this.buckets.set(face, bucket);
    return bucket;
  }

  private grow(bucket: DetailBucket): void {
    const capacity = bucket.capacity * 2;
    const names = ['pos', 'quat', 'color', 'label'] as const;
    const attrs = ['aCurrPosScale', 'aCurrQuat', 'aInstColorPulse', 'aLabelInfo'];
    for (let i = 0; i < names.length; i++) {
      const old = bucket[names[i]];
      const array = new Float32Array(capacity * old.itemSize);
      array.set(old.array as Float32Array);
      const next = new THREE.InstancedBufferAttribute(array, old.itemSize);
      bucket[names[i]] = next;
      bucket.geometry.setAttribute(attrs[i], next);
    }
    bucket.capacity = capacity;
  }

  private flush(renderer: THREE.WebGPURenderer): void {
    let any = false;
    for (const bucket of this.buckets.values()) {
      bucket.geometry.instanceCount = bucket.count;
      bucket.mesh.visible = bucket.count > 0;
      if (bucket.count > 0) {
        any = true;
        bucket.pos.needsUpdate = true;
        bucket.quat.needsUpdate = true;
        bucket.color.needsUpdate = true;
        bucket.label.needsUpdate = true;
      }
    }
    if (any) renderer.render(this.scene, this.camera);
    for (const bucket of this.buckets.values()) bucket.count = 0;
  }

  private carve(renderer: THREE.WebGPURenderer, offset: number): void {
    this.craterUv.set(this.data[offset], this.data[offset + 1], this.data[offset + 2], 0);
    renderer.render(this.craterScene, this.craterCamera);
  }

  /** Draws history from start onward. The caller restores the previous render target and clear state. */
  draw(renderer: THREE.WebGPURenderer, start: number, rebuild: boolean): void {
    if (!this.target || (!rebuild && !this.active)) return;
    if (rebuild) {
      this.active = true;
      this.region.set(this.centerX, this.centerZ, this.width, this.depth);
      this.camera.left = this.centerX - this.width / 2;
      this.camera.right = this.centerX + this.width / 2;
      this.camera.top = -this.centerZ + this.depth / 2;
      this.camera.bottom = -this.centerZ - this.depth / 2;
      this.camera.updateProjectionMatrix();
    }
    renderer.setRenderTarget(this.target);
    renderer.autoClear = false;
    if (rebuild) {
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, true, false);
    }
    const halfW = this.width / 2 + 1;
    const halfD = this.depth / 2 + 1;
    for (let i = start; i < this.count; i++) {
      const o = i * STRIDE;
      const top = this.data[o + 8];
      if (top < 0) {
        this.flush(renderer);
        this.carve(renderer, o);
        continue;
      }
      const x = this.data[o];
      const z = this.data[o + 2];
      if (Math.abs(x - this.centerX) > halfW || Math.abs(z - this.centerZ) > halfD) continue;
      const face = this.data[o + 7];
      const b = this.bucket(face);
      if (b.count >= b.capacity) this.grow(b);
      const k = b.count;
      const p = b.pos.array as Float32Array;
      const q = b.quat.array as Float32Array;
      const c = b.color.array as Float32Array;
      const l = b.label.array as Float32Array;
      p[k * 4] = x;
      p[k * 4 + 1] = this.data[o + 1];
      p[k * 4 + 2] = z;
      p[k * 4 + 3] = 0.85;
      q[k * 4] = this.data[o + 3];
      q[k * 4 + 1] = this.data[o + 4];
      q[k * 4 + 2] = this.data[o + 5];
      q[k * 4 + 3] = this.data[o + 6];
      c[k * 4] = this.color(b, 0);
      c[k * 4 + 1] = this.color(b, 1);
      c[k * 4 + 2] = this.color(b, 2);
      c[k * 4 + 3] = 0;
      l[k * 2] = top;
      l[k * 2 + 1] = face >= 2 && face <= 100 ? face * 4 + (face >= 30 ? 2 : 0) : 0;
      b.count++;
    }
    this.flush(renderer);
  }

  private readonly colors = new Map<number, readonly [number, number, number]>();
  private color(bucket: DetailBucket, channel: number): number {
    let c = this.colors.get(bucket.face);
    if (!c) {
      c = colorForFaceBucket(bucket.face);
      this.colors.set(bucket.face, c);
    }
    return c[channel];
  }

  dispose(): void {
    for (const b of this.buckets.values()) b.geometry.dispose();
    this.buckets.clear();
    this.target?.dispose();
    this.craterMesh.geometry.dispose();
    (this.craterMesh.material as THREE.Material).dispose();
  }
}
